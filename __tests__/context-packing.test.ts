import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { loadConfig } from "../src/config/load-config.js";
import { openDatabase } from "../src/db/connection.js";
import { GraphRepository } from "../src/db/repositories.js";
import { indexProject } from "../src/indexer.js";
import { ToolHandler, tools } from "../src/mcp/tools.js";
import { buildContext } from "../src/query/context-builder.js";
import { createFixtureDocs } from "./fixtures.js";

const tempDirs: string[] = [];

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe("context packing surfaces", () => {
  it("uses stored vectors when available and reports MMR selection diagnostics", async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "mdgraph-context-packing-surface-"));
    tempDirs.push(root);
    createFixtureDocs(root);
    await indexProject(root, { full: true, semantic: true });

    const repository = new GraphRepository(openDatabase(root));
    try {
      const context = buildContext(repository, loadConfig(root), "AuthService RedisTimeoutError", {
        debug: true,
        packingStrategy: "mmr"
      });
      expect(context.packing).toMatchObject({
        strategy: "mmr",
        similarity: "embedding-cosine",
        mmrLambda: 0.65
      });
      expect(context.debug?.packingSelections?.length).toBe(context.items.length);
      expect(context.debug?.packingSelections?.every((selection) => (
        selection.queryRelevance >= 0
        && selection.redundancyPenalty >= 0
        && Number.isFinite(selection.mmrScore)
      ))).toBe(true);
    } finally {
      repository.close();
    }

    const cli = spawnSync(process.execPath, [
      "dist/bin/mdgraph.js",
      "context",
      "AuthService RedisTimeoutError",
      "--packing",
      "mmr",
      "--mmr-lambda",
      "0.5",
      "--debug",
      "--json",
      "--path",
      root
    ], { cwd: path.resolve("."), encoding: "utf8" });
    expect(cli.status, cli.stderr).toBe(0);
    expect(JSON.parse(cli.stdout)).toMatchObject({
      packing: { strategy: "mmr", mmrLambda: 0.5 },
      debug: { packingStrategy: "mmr", mmrLambda: 0.5 }
    });
  });

  it("keeps five MCP tools while adding an optional context packing selector", async () => {
    const definition = tools.find((tool) => tool.name === "mdgraph_context");
    expect(tools).toHaveLength(5);
    expect(definition?.inputSchema.properties.packingStrategy).toMatchObject({
      type: "string",
      enum: ["mmr-style-document-round-robin", "mmr"]
    });

    const root = fs.mkdtempSync(path.join(os.tmpdir(), "mdgraph-context-packing-mcp-"));
    tempDirs.push(root);
    createFixtureDocs(root);
    await indexProject(root, { full: true });
    const result = await new ToolHandler(root).executeAsync("mdgraph_context", {
      query: "AuthService",
      packingStrategy: "mmr"
    });
    expect(result.structuredContent).toMatchObject({
      context: { packing: { strategy: "mmr", similarity: "lexical-jaccard" } }
    });
  });
});

describe("context document type preference", () => {
  const query = "ENOSPC";
  const design = "docs/storage-design.md";
  const adr = "docs/storage-decision.md";
  const api = "docs/storage-api.md";
  const related = "docs/storage-history.md";
  const untyped = "docs/legacy.md";

  async function indexTypeFixtures(): Promise<string> {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "mdgraph-context-type-"));
    tempDirs.push(root);
    fs.mkdirSync(path.join(root, "docs"));
    const files = {
      [design]: "---\ntype: design\n---\n# ENOSPC\n\nENOSPC interrupts a storage write with the QuotaExhausted marker. See [background](storage-history.md).\n",
      [adr]: "---\ntype: adr\n---\n# Storage recovery decision\n\nRetry the interrupted write after freeing space when ENOSPC occurs.\n\n## Decision consequences\n\nENOSPC must be reported to the caller.\n",
      [api]: "---\ntype: api\n---\n# Storage recovery API\n\nENOSPC is reported as a storage error.\n",
      [related]: "---\ntype: adr\n---\n# Storage history\n\nEarlier decisions were recorded here.\n",
      [untyped]: "# Legacy storage notes\n\nENOSPC is reported in the log.\n"
    };
    for (const [file, content] of Object.entries(files)) {
      fs.writeFileSync(path.join(root, file), content);
    }
    await indexProject(root, { full: true });
    return root;
  }

  it.each(["mmr-style-document-round-robin", "mmr"] as const)(
    "prioritizes one direct match in %s packing and preserves known files",
    async (packingStrategy) => {
      const root = await indexTypeFixtures();
      const repository = new GraphRepository(openDatabase(root));
      try {
        const config = loadConfig(root);
        const options = { packingStrategy, maxChars: 8000 };
        const baseline = buildContext(repository, config, query, options);
        expect(baseline.items[0]?.path).toBe(design);
        expect(baseline.items.find((item) => item.path === related)?.reason).toContain("graph expansion");
        expect(baseline.items.some((item) => item.path === untyped)).toBe(true);
        expect(buildContext(repository, config, query, { ...options, preferType: "incident" })).toEqual(baseline);

        const graphOnly = buildContext(repository, config, "QuotaExhausted", options);
        expect(graphOnly.items.find((item) => item.path === related)?.reason).toContain("graph expansion");
        expect(buildContext(repository, config, "QuotaExhausted", { ...options, preferType: "adr" })).toEqual(graphOnly);

        const preferred = buildContext(repository, config, query, { ...options, preferType: "adr" });
        const first = preferred.items[0]!;
        expect(first.path).toBe(adr);
        expect(first.reason).toContain(baseline.items.find((item) => item.nodeId === first.nodeId)!.reason);
        expect(first.reason).toContain("preferred document type: adr");
        expect(preferred.items.filter((item) => item.reason.includes("preferred document type:"))).toEqual([first]);
        expect(preferred.items.map((item) => item.nodeId).sort()).toEqual(
          baseline.items.map((item) => item.nodeId).sort()
        );

        const known = buildContext(repository, config, query, {
          ...options,
          knownFiles: [api],
          preferType: "adr"
        });
        expect(known.items[0]?.path).toBe(api);
        expect(known.items.find((item) => item.path !== api)?.path).toBe(adr);
      } finally {
        repository.close();
      }
    }
  );

  it.each(["mmr-style-document-round-robin", "mmr"] as const)(
    "packs a preferred direct excerpt within the budget left by known files in %s packing",
    async (packingStrategy) => {
      const root = fs.mkdtempSync(path.join(os.tmpdir(), "mdgraph-context-type-budget-"));
      tempDirs.push(root);
      const broadQuery = "alpha_bravo_charlie_delta_echo_foxtrot_golf_hotel_india_juliet_kilo_lima_mike";
      const knownFile = "known.md";
      const preferredFile = "decision.md";
      fs.writeFileSync(path.join(root, knownFile), "# Known context\n\nPreviously identified evidence about this workspace.\n");
      fs.writeFileSync(path.join(root, preferredFile), `---\ntype: adr\n---\n# Decision\n\n😀 ${broadQuery}\n`);
      for (let index = 0; index < 8; index += 1) {
        fs.writeFileSync(path.join(root, `design-${index}.md`), `---\ntype: design\n---\n# Design ${index}\n\n${broadQuery} describes a substantially longer design document.\n`);
      }
      await indexProject(root, { full: true });

      const repository = new GraphRepository(openDatabase(root));
      try {
        const config = loadConfig(root);
        const options = { packingStrategy, knownFiles: [knownFile], debug: true };
        const full = buildContext(repository, config, broadQuery, options);
        const known = full.items[0]!;
        expect(known.path).toBe(knownFile);
        expect(known.truncated).toBeUndefined();

        const maxChars = known.content.length + 7;
        const baseline = buildContext(repository, config, broadQuery, { ...options, maxChars });
        expect(baseline.items.some((item) => item.path === preferredFile)).toBe(false);
        const preferred = buildContext(repository, config, broadQuery, { ...options, maxChars, preferType: "adr" });
        expect(preferred.items[0]).toMatchObject({ path: knownFile, content: known.content });
        expect(preferred.items[0]?.truncated).toBeUndefined();
        const firstDirect = preferred.items[1];
        expect(firstDirect).toMatchObject({
          path: preferredFile,
          truncated: true,
          reason: expect.stringContaining("preferred document type: adr")
        });
        expect(firstDirect?.content).toContain("😀");
        expect(preferred.items.filter((item) => item.reason.includes("preferred document type:"))).toEqual([firstDirect]);
        expect(preferred.usedChars).toBeLessThanOrEqual(maxChars);
        expect(buildContext(repository, config, broadQuery, { ...options, maxChars, preferType: "incident" })).toEqual(baseline);

        const oneChar = buildContext(repository, config, broadQuery, {
          packingStrategy,
          maxChars: 1,
          preferType: "adr"
        });
        expect(oneChar.items[0]).toMatchObject({ path: preferredFile, content: "a", truncated: true });
        expect(oneChar.usedChars).toBe(1);
      } finally {
        repository.close();
      }
    }
  );

  it("exposes an optional document type and applies it through the MCP context tool", async () => {
    const definition = tools.find((tool) => tool.name === "mdgraph_context");
    expect(definition?.inputSchema.required).toEqual(["query"]);
    expect(definition?.inputSchema.properties.preferType).toMatchObject({
      type: "string",
      enum: expect.arrayContaining(["adr", "api"])
    });

    const root = await indexTypeFixtures();
    const handler = new ToolHandler(root);
    const result = await handler.executeAsync("mdgraph_context", { query, preferType: "api" });
    const { context } = result.structuredContent as { context: ReturnType<typeof buildContext> };
    expect(context.items[0]).toMatchObject({
      path: api,
      reason: expect.stringContaining("preferred document type: api")
    });
    expect(handler.execute("mdgraph_context", { query, preferType: "api" }).structuredContent).toMatchObject({
      context: { items: context.items }
    });
    await expect(handler.executeAsync("mdgraph_context", { query, preferType: "unknown" }))
      .rejects.toThrow(/preferType/);
  });
});
