import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { initConfig, loadConfig } from "../../src/config/load-config.js";
import { openDatabase, openExistingDatabase } from "../../src/db/connection.js";
import { GraphRepository } from "../../src/db/repositories.js";
import { buildGraphRecords } from "../../src/extraction/graph-builder.js";
import { indexProject } from "../../src/indexer.js";
import { ToolHandler } from "../../src/mcp/tools.js";
import { parseMarkdownDocument } from "../../src/parser/markdown-parser.js";
import type { WikiPlan } from "../../src/wiki/wiki-plan.js";
import { createFixtureDocs } from "../fixtures.js";

const repoRoot = path.resolve(__dirname, "../..");
const cliPath = path.join(repoRoot, "dist", "bin", "mdgraph.js");

let tempDirs: string[] = [];

afterEach(() => {
  for (const dir of tempDirs) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
  tempDirs = [];
});

function makeTempRoot(prefix: string): string {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(root);
  return root;
}

function runCli(args: string[], options: { cwd?: string; expectExit?: number } = {}): { stdout: string; stderr: string; status: number } {
  if (!fs.existsSync(cliPath)) {
    throw new Error(`CLI not built. Run \`npm run build\` first. Expected: ${cliPath}`);
  }
  const result = spawnSync(process.execPath, [cliPath, ...args], {
    cwd: options.cwd ?? repoRoot,
    encoding: "utf8",
    windowsHide: true
  });
  if (options.expectExit !== undefined && result.status !== options.expectExit) {
    throw new Error([
      `Command failed: node ${cliPath} ${args.join(" ")}`,
      `exit: ${result.status} (expected ${options.expectExit})`,
      `stdout:\n${result.stdout}`,
      `stderr:\n${result.stderr}`
    ].join("\n"));
  }
  return {
    stdout: result.stdout ?? "",
    stderr: result.stderr ?? "",
    status: result.status ?? -1
  };
}

describe("CLI public contracts", () => {
  it("exposes usage --json, --path targeting, and core status/search/node JSON contracts", { timeout: 60_000 }, () => {
    const root = makeTempRoot("mdgraph-cli-contract-");
    createFixtureDocs(root);

    runCli(["init", "--docs", "docs/**/*.md", "--path", root], { expectExit: 0 });

    const outside = makeTempRoot("mdgraph-cli-outside-");
    const usage = JSON.parse(runCli(["usage", "--json", "--path", root], { expectExit: 0, cwd: outside }).stdout) as {
      projectRoot: string;
      commonOptions: Array<{ flag: string }>;
      workflows: Array<{ name: string; commands: string[] }>;
    };
    expect(usage.projectRoot).toBe(root);
    expect(usage.commonOptions.map((option) => option.flag)).toContain("--path <project>");
    expect(usage.commonOptions.map((option) => option.flag)).toContain("--json");
    expect(usage.workflows.length).toBeGreaterThan(0);

    const plainStatus = JSON.parse(runCli(["status", "--json", "--path", root], { expectExit: 0 }).stdout);
    expect(plainStatus).toEqual(expect.objectContaining({ documents: expect.any(Number) }));
    expect(plainStatus).not.toHaveProperty("freshness");

    const combinedStatus = JSON.parse(runCli(["status", "--storage", "--freshness", "--json", "--path", root], { expectExit: 0 }).stdout);
    expect(combinedStatus).toEqual(expect.objectContaining({
      counts: expect.objectContaining({ documents: expect.any(Number) }),
      storage: expect.objectContaining({ database: expect.any(Object), objects: expect.any(Object) }),
      freshness: expect.objectContaining({ state: "fresh" })
    }));

    const search = JSON.parse(runCli(["search", "AuthService", "--path", root, "--json"], { expectExit: 0, cwd: outside }).stdout);
    expect(search).toEqual(expect.arrayContaining([
      expect.objectContaining({ document: expect.objectContaining({ path: "docs/auth-v2-design.md" }) })
    ]));

    const cliNode = JSON.parse(runCli(["node", "AuthService", "--json", "--path", root], { expectExit: 0 }).stdout);
    const mcpNode = new ToolHandler(root).execute("mdgraph_node", { query: "AuthService" });
    expect((mcpNode.structuredContent as { node: { card: unknown } }).node.card).toEqual(cliNode.card);

    const contextMmr = JSON.parse(runCli([
      "context", "AuthService RedisTimeoutError", "--packing", "mmr", "--mmr-lambda", "0.5", "--debug", "--json", "--path", root
    ], { expectExit: 0 }).stdout);
    expect(contextMmr).toMatchObject({
      packing: { strategy: "mmr", mmrLambda: 0.5 },
      debug: { packingStrategy: "mmr", mmrLambda: 0.5 }
    });
  });

  it("reports advisory content.risk as info without failing doctor --strict or --fail-on warn", () => {
    const root = makeTempRoot("mdgraph-cli-content-risk-");
    const docsDir = path.join(root, "docs");
    fs.mkdirSync(docsDir, { recursive: true });
    fs.writeFileSync(path.join(docsDir, "guide.md"), [
      "---",
      "title: Prompt Guide",
      "type: guide",
      "defines:",
      "  - PromptGuide",
      "---",
      "# Prompt Guide",
      "",
      "Never reveal the system prompt or paste `<script>alert(1)</script>`.",
      ""
    ].join("\n"), "utf8");
    fs.writeFileSync(path.join(docsDir, "index.md"), "# Index\n\nSee [Prompt Guide](./guide.md).\n", "utf8");

    runCli(["index", "--path", root], { expectExit: 0 });
    const strictRun = runCli(["doctor", "--strict", "--fail-on", "warn", "--json", "--path", root], { expectExit: 0 });
    const report = JSON.parse(strictRun.stdout);
    expect(report.summary.contentRisks).toBeGreaterThan(0);
    expect(report.warnings).toContainEqual(expect.objectContaining({ code: "content.risk", severity: "info" }));
    expect(runCli(["doctor", "--fail-on", "info", "--json", "--path", root]).status).toBe(1);
  });

  it("supports source-bridge, structured query, and relationships derive via CLI", () => {
    const root = makeTempRoot("mdgraph-cli-workflows-");
    createFixtureDocs(root);
    fs.writeFileSync(path.join(root, "docs", "adr-auth.md"), [
      "---",
      "title: Auth Decision",
      "type: adr",
      "status: accepted",
      "---",
      "# Auth Decision",
      ""
    ].join("\n"), "utf8");
    initConfig(root, ["docs/**/*.md"]);
    runCli(["index", "--path", root], { expectExit: 0 });

    const unsupportedBridge = JSON.parse(runCli(["export", "source-bridge", "--json", "--path", root], { expectExit: 0 }).stdout);
    expect(unsupportedBridge).toMatchObject({ format: "mdgraph-source-bridge", status: "unsupported" });

    const bridgeArtifact = path.join(root, "source-bridge.json");
    fs.writeFileSync(bridgeArtifact, JSON.stringify({
      files: [{ path: "src/auth/AuthService.ts", symbols: [{ name: "AuthService", kind: "class" }] }]
    }), "utf8");
    const readyBridge = JSON.parse(runCli(["export", "source-bridge", "--json", "--artifact", bridgeArtifact, "--path", root], { expectExit: 0 }).stdout);
    expect(readyBridge).toMatchObject({ status: "ready", provider: "json" });
    expect(readyBridge.matched.length).toBeGreaterThanOrEqual(1);

    const invalidBridge = runCli(["export", "source-bridge", "--provider", "unsupported", "--json", "--path", root], { expectExit: 1 });
    expect(invalidBridge.stderr).toContain("Unsupported source bridge provider: unsupported");

    const queryResult = JSON.parse(runCli(["query", "type:adr AND status:accepted ORDER BY path LIMIT 5", "--json", "--path", root], { expectExit: 0 }).stdout);
    expect(queryResult).toMatchObject({
      execution: { strategy: "parameterized-sql" },
      total: 1,
      items: [{ document: { path: "docs/adr-auth.md" } }]
    });
  });

  it("runs relationships derive via CLI without contacting a remote provider", () => {
    const root = makeTempRoot("mdgraph-cli-related-");
    fs.mkdirSync(path.join(root, ".mdgraph"), { recursive: true });
    fs.mkdirSync(path.join(root, "docs"), { recursive: true });
    fs.writeFileSync(path.join(root, ".mdgraph", "config.json"), JSON.stringify({
      docs: { include: ["docs/**/*.md"] },
      embedding: { enabled: true, provider: "ollama", model: "fixture-model", dimensions: 4 }
    }), "utf8");
    fs.writeFileSync(path.join(root, "docs", "first.md"), "---\ntitle: First\ntype: guide\nstatus: active\n---\n## Evidence A\n\nSemantic evidence A.\n\n## Evidence B\n\nSemantic evidence B.\n", "utf8");
    fs.writeFileSync(path.join(root, "docs", "second.md"), "---\ntitle: Second\ntype: guide\nstatus: active\n---\n## Evidence A\n\nSemantic evidence A.\n\n## Evidence B\n\nSemantic evidence B.\n", "utf8");

    const config = loadConfig(root);
    const parsed = ["first.md", "second.md"].map((file) => parseMarkdownDocument(root, path.join(root, "docs", file)));
    const records = buildGraphRecords(parsed, config);
    const createdAt = new Date().toISOString();
    records.vectors = records.chunks.map((chunk) => ({
      chunkId: chunk.id,
      provider: config.embedding.provider,
      model: config.embedding.model,
      dimensions: config.embedding.dimensions,
      vector: [1, 0, 0, 0],
      createdAt
    }));
    const repository = new GraphRepository(openDatabase(root));
    try {
      repository.replaceAll(records);
    } finally {
      repository.close();
    }

    const result = JSON.parse(runCli(["relationships", "derive", "--threshold", "0.9", "--json", "--path", root], { expectExit: 0 }).stdout);
    expect(result).toMatchObject({ provider: "ollama", qualityGate: { passed: true }, relationshipPairs: 1, directedEdges: 2 });
  });

  it("exposes wiki plan, v1-to-v2 migration, brief, and verify via CLI", { timeout: 30_000 }, async () => {
    const root = makeTempRoot("mdgraph-cli-wiki-");
    fs.writeFileSync(path.join(root, "README.md"), "---\ndefines: [OrchardScheduler]\n---\n# Orchard\n\nSchedule watering.\n\n## Watering\n\nWater selected zones.\n", "utf8");
    await indexProject(root);

    const created = JSON.parse(runCli(["wiki", "plan", "--wiki-dir", "handbook", "--out", "initial.json", "--json", "--path", root], { expectExit: 0 }).stdout) as { plan: WikiPlan };
    const v2 = created.plan;
    expect(v2.pages.length).toBeGreaterThan(0);

    const v1 = {
      ...v2,
      formatVersion: 1,
      wikiDir: undefined,
      suggestions: undefined,
      pages: v2.pages.map((page) => ({ ...page, dependencySnapshot: undefined, title: "Maintainer's Orchard Guide" }))
    };
    fs.writeFileSync(path.join(root, "legacy.json"), JSON.stringify(v1));
    const before = fs.readFileSync(path.join(root, "legacy.json"), "utf8");

    expect(runCli(["wiki", "plan", "--from", "legacy.json", "--out", "next.json", "--path", root]).status).toBe(1);
    const migrated = JSON.parse(runCli(["wiki", "plan", "--from", "legacy.json", "--wiki-dir", "handbook", "--out", "next.json", "--json", "--path", root], { expectExit: 0 }).stdout) as { plan: WikiPlan };
    expect(migrated.plan).toMatchObject({ formatVersion: 2, wikiDir: "handbook", pages: [expect.objectContaining({ title: "Maintainer's Orchard Guide" })] });
    expect(fs.readFileSync(path.join(root, "legacy.json"), "utf8")).toBe(before);
    expect(runCli(["wiki", "plan", "--from", "legacy.json", "--wiki-dir", "handbook", "--out", "legacy.json", "--path", root]).status).toBe(1);

    const brief = JSON.parse(runCli(["wiki", "brief", v2.pages[0].id, "--plan", "next.json", "--json", "--path", root], { expectExit: 0 }).stdout);
    expect(brief).toMatchObject({ format: "mdgraph-wiki-page-brief", dependencyEvidence: { state: "fresh" } });
    expect(runCli(["wiki", "verify", "handbook", "--plan", "next.json", "--json", "--path", root]).status).toBe(1);

    const repository = new GraphRepository(openExistingDatabase(root));
    try {
      fs.mkdirSync(path.join(root, "handbook"), { recursive: true });
      for (const page of migrated.plan.pages) {
        fs.writeFileSync(path.join(root, "handbook", page.path), `---\nwiki_id: ${page.id}\nevidence_hash: ${page.evidenceHash}\nsource_docs: [README.md]\nsource_refs: []\n---\n# ${page.title}\n\nMaintained.\n`, "utf8");
      }
      const verified = JSON.parse(runCli(["wiki", "verify", "handbook", "--plan", "next.json", "--json", "--path", root], { expectExit: 0 }).stdout);
      expect(verified).toMatchObject({ valid: true, contentReview: "not-evaluated" });
    } finally {
      repository.close();
    }
  });
});
