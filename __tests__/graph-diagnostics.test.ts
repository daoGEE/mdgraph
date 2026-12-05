import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { formatDoctorReport, runDoctor, type DoctorReport } from "../src/analysis/doctor.js";
import { collectDoctorScope } from "../src/analysis/doctor-scope.js";
import { DEFAULT_CONFIG } from "../src/config/load-config.js";
import { openDatabase } from "../src/db/connection.js";
import { GraphRepository } from "../src/db/repositories.js";
import { indexProject } from "../src/indexer.js";
import { stableId } from "../src/utils/id.js";

let tempDirs: string[] = [];

afterEach(() => {
  for (const dir of tempDirs) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
  tempDirs = [];
});

describe("graph diagnostics", () => {
  it("reports dead links, stale source refs, and missing definitions", async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "mdgraph-doctor-"));
    tempDirs.push(root);
    const docsDir = path.join(root, "docs");
    fs.mkdirSync(docsDir, { recursive: true });
    fs.writeFileSync(path.join(docsDir, "broken-design.md"), [
      "---",
      "title: Broken Design",
      "type: design",
      "source_refs:",
      "  - src/missing.ts",
      "---",
      "# Broken Design",
      "",
      "See [missing](./missing.md) and [[missing-note]].",
      ""
    ].join("\n"), "utf8");

    await indexProject(root);
    const report = await runDoctor(root);

    expect(report.summary.deadLinks).toBe(2);
    expect(report.summary.staleSourceRefs).toBe(1);
    expect(report.summary.missingDefinitions).toBe(1);
    expect(report.deadLinks.map((issue) => issue.kind).sort()).toEqual(["markdown", "wikilink"]);
    expect(report.warnings.map((warning) => warning.code)).toEqual(expect.arrayContaining([
      "link.dead",
      "source_ref.missing",
      "definition.missing"
    ]));
    expect(report.warnings.find((warning) => warning.code === "link.dead")).toMatchObject({
      severity: "error",
      affectedNodes: [{ kind: "document", path: "docs/broken-design.md", line: 9 }]
    });
    expect(report.warnings.find((warning) => warning.code === "source_ref.missing")).toMatchObject({
      severity: "error",
      affectedNodes: [{ kind: "source_ref", path: "src/missing.ts" }]
    });
  });

  it("reports source refs outside the project root without probing outside files", async () => {
    const parent = fs.mkdtempSync(path.join(os.tmpdir(), "mdgraph-doctor-source-root-"));
    tempDirs.push(parent);
    const root = path.join(parent, "root");
    const sibling = path.join(parent, "sibling");
    const docsDir = path.join(root, "docs");
    fs.mkdirSync(docsDir, { recursive: true });
    fs.mkdirSync(sibling, { recursive: true });
    fs.writeFileSync(path.join(sibling, "outside.ts"), "export const outside = true;\n", "utf8");
    fs.writeFileSync(path.join(docsDir, "outside-ref.md"), [
      "---",
      "title: Outside Ref",
      "source_refs:",
      "  - ../sibling/outside.ts",
      "---",
      "# Outside Ref",
      ""
    ].join("\n"), "utf8");

    await indexProject(root);
    const report = await runDoctor(root);

    expect(report.summary.staleSourceRefs).toBe(1);
    expect(report.staleSourceRefs[0]).toMatchObject({
      expectedPath: "outside project root",
      sourceRef: { path: "../sibling/outside.ts" }
    });
  });

  it("reports stale indexes without mixing current files with old graph data", async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "mdgraph-doctor-stale-"));
    tempDirs.push(root);
    const docsDir = path.join(root, "docs");
    fs.mkdirSync(docsDir, { recursive: true });
    const idPath = path.join(docsDir, "id-change.md");
    const modifiedPath = path.join(docsDir, "modified.md");
    const deletedPath = path.join(docsDir, "deleted.md");
    fs.writeFileSync(idPath, "---\nid: old-id\n---\n# ID Change\n", "utf8");
    fs.writeFileSync(modifiedPath, "# Modified\n\nOriginal.\n", "utf8");
    fs.writeFileSync(deletedPath, "# Deleted\n", "utf8");

    await indexProject(root);
    fs.writeFileSync(idPath, "---\nid: new-id\n---\n# ID Change\n", "utf8");
    fs.writeFileSync(modifiedPath, "# Modified\n\nChanged with [missing](./missing.md).\n", "utf8");
    fs.rmSync(deletedPath);
    fs.writeFileSync(path.join(docsDir, "added.md"), "# Added\n", "utf8");

    const report = await runDoctor(root);
    const staleIndex = report.staleIndex;

    expect(staleIndex?.stale).toBe(true);
    expect(staleIndex?.recommendation).toContain("mdgraph index");
    expect(staleIndex?.issues.map((issue: { reason: string }) => issue.reason).sort()).toEqual(["added", "deleted", "id_changed", "modified"]);
    expect(report.warnings).toHaveLength(4);
    expect(report.warnings.every((warning) => warning.code === "index.stale" && warning.severity === "error")).toBe(true);
    expect(report.summary.deadLinks).toBe(0);

    const repository = new GraphRepository(openDatabase(root));
    try {
      expect(repository.documentHashes().get("docs/id-change.md")?.id).toBe(stableId("document", "old-id"));
    } finally {
      repository.close();
    }
  });

  it("does not report existing relative Markdown links as dead", async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "mdgraph-doctor-links-"));
    tempDirs.push(root);
    const docsDir = path.join(root, "docs");
    fs.mkdirSync(docsDir, { recursive: true });
    fs.writeFileSync(path.join(root, "README.md"), "# Project\n\nSee [Plan](docs/Plan_00_20260618.md).\n", "utf8");
    fs.writeFileSync(path.join(docsDir, "Plan_00_20260618.md"), "# Plan\n\nSee [Review](Review.md).\n", "utf8");
    fs.writeFileSync(path.join(docsDir, "Review.md"), "# Review\n", "utf8");

    await indexProject(root);
    const report = await runDoctor(root);

    expect(report.summary.deadLinks).toBe(0);
  });

  it("checks reference links at their use site and resolves encoded Markdown URLs", async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "mdgraph-reference-links-"));
    tempDirs.push(root);
    fs.writeFileSync(path.join(root, "README.md"), [
      "# Project", "[Guide][manual] and [missing][broken].", "[Image](image.png?preview=.md).",
      "", "[manual]: guide%2Emd?view=1#intro", "[broken]: absent.md"
    ].join("\n"));
    fs.writeFileSync(path.join(root, "guide.md"), "# Intro\n");
    await indexProject(root);
    const report = await runDoctor(root);
    expect(report.deadLinks).toEqual([{ documentPath: "README.md", line: 2, target: "absent.md", kind: "markdown" }]);
    const repository = new GraphRepository(openDatabase(root));
    try {
      expect(repository.allEdges().filter((edge) => edge.kind === "LINKS_TO")).toHaveLength(1);
    } finally {
      repository.close();
    }
  });

  it("reports front matter diagnostics as typed warnings", async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "mdgraph-doctor-frontmatter-"));
    tempDirs.push(root);
    const docsDir = path.join(root, "docs");
    fs.mkdirSync(docsDir, { recursive: true });
    fs.writeFileSync(path.join(docsDir, "invalid-yaml.md"), ["---", "title: [broken", "---", "# Invalid YAML", ""].join("\n"), "utf8");
    fs.writeFileSync(path.join(docsDir, "not-mapping.md"), ["---", "- item", "---", "# Not Mapping", ""].join("\n"), "utf8");
    fs.writeFileSync(path.join(docsDir, "unclosed.md"), ["---", "title: Missing Close", "# Missing Close", ""].join("\n"), "utf8");
    fs.writeFileSync(path.join(docsDir, "bad-fields.md"), [
      "---",
      "title: 42",
      "type: mystery",
      "tags: [ok, 7]",
      "---",
      "# Bad Fields",
      ""
    ].join("\n"), "utf8");

    await indexProject(root);
    const report = await runDoctor(root);
    const frontMatterWarnings = report.warnings.filter((warning) => warning.code.startsWith("front_matter."));

    expect(frontMatterWarnings.map((warning) => warning.code)).toEqual(expect.arrayContaining([
      "front_matter.invalid_yaml",
      "front_matter.not_mapping",
      "front_matter.unclosed",
      "front_matter.invalid_field"
    ]));
    expect(frontMatterWarnings.every((warning) => warning.severity === "warn")).toBe(true);
    expect(frontMatterWarnings.find((warning) => warning.code === "front_matter.invalid_field")).toMatchObject({
      affectedNodes: [{ kind: "document", path: "docs/bad-fields.md" }]
    });
    expect(frontMatterWarnings
      .filter((warning) => warning.code === "front_matter.invalid_field")
      .map((warning) => [warning.evidence.field, warning.evidence.line])
      .sort()).toEqual([
        ["tags", 4],
        ["title", 2],
        ["type", 3]
      ]);
  });

  it("reports active documents that still reference deprecated or superseded documents", async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "mdgraph-doctor-lifecycle-"));
    tempDirs.push(root);
    const docsDir = path.join(root, "docs");
    fs.mkdirSync(docsDir, { recursive: true });
    fs.writeFileSync(path.join(docsDir, "current.md"), [
      "# Current",
      "",
      "See [Deprecated](./deprecated.md), [Status Superseded](./superseded-status.md), [Deprecated By](./superseded-deprecated-by.md), and [Reverse Supersedes](./superseded-reverse.md).",
      ""
    ].join("\n"), "utf8");
    fs.writeFileSync(path.join(docsDir, "replacement-deprecated-by.md"), [
      "---",
      "title: Deprecated By Replacement",
      "---",
      "# Deprecated By Replacement",
      ""
    ].join("\n"), "utf8");
    fs.writeFileSync(path.join(docsDir, "replacement-reverse.md"), [
      "---",
      "title: Reverse Replacement",
      "supersedes: [superseded-reverse]",
      "---",
      "# Reverse Replacement",
      ""
    ].join("\n"), "utf8");
    fs.writeFileSync(path.join(docsDir, "deprecated.md"), [
      "---",
      "title: Deprecated",
      "status: deprecated",
      "---",
      "# Deprecated",
      ""
    ].join("\n"), "utf8");
    fs.writeFileSync(path.join(docsDir, "superseded-status.md"), [
      "---",
      "title: Status Superseded",
      "status: superseded",
      "---",
      "# Status Superseded",
      ""
    ].join("\n"), "utf8");
    fs.writeFileSync(path.join(docsDir, "superseded-deprecated-by.md"), [
      "---",
      "title: Deprecated By Superseded",
      "deprecated_by: [replacement-deprecated-by]",
      "---",
      "# Deprecated By Superseded",
      ""
    ].join("\n"), "utf8");
    fs.writeFileSync(path.join(docsDir, "superseded-reverse.md"), [
      "# Reverse Superseded",
      ""
    ].join("\n"), "utf8");

    await indexProject(root);
    const report = await runDoctor(root);

    expect(report.warnings.map((warning) => warning.code)).toEqual(expect.arrayContaining([
      "document.deprecated_referenced",
      "document.superseded_referenced"
    ]));
    expect(report.warnings.find((warning) => warning.code === "document.deprecated_referenced")).toMatchObject({
      severity: "warn",
      affectedNodes: [
        { kind: "document", path: "docs/current.md", line: 3 },
        { kind: "document", path: "docs/deprecated.md" }
      ]
    });
    expect(report.warnings.find((warning) => warning.code === "document.superseded_referenced")).toMatchObject({
      severity: "warn",
      affectedNodes: [
        { kind: "document", path: "docs/current.md", line: 3 },
        { kind: "document", path: "docs/superseded-deprecated-by.md" }
      ]
    });
    expect(report.warnings
      .filter((warning) => warning.code === "document.superseded_referenced")
      .map((warning) => warning.affectedNodes[1]?.path)
      .sort()).toEqual([
        "docs/superseded-deprecated-by.md",
        "docs/superseded-reverse.md",
        "docs/superseded-status.md"
      ]);
  });

  it("includes directly related graph documents in scoped doctor reports", async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "mdgraph-doctor-scoped-related-"));
    tempDirs.push(root);
    const docsDir = path.join(root, "docs");
    fs.mkdirSync(docsDir, { recursive: true });
    fs.writeFileSync(path.join(docsDir, "a.md"), [
      "---",
      "title: A Design",
      "type: design",
      "defines: [AThing]",
      "---",
      "# A Design",
      "",
      "See [B](./b.md).",
      ""
    ].join("\n"), "utf8");
    fs.writeFileSync(path.join(docsDir, "b.md"), [
      "---",
      "title: B Design",
      "type: design",
      "defines: [BThing]",
      "---",
      "# B Design",
      ""
    ].join("\n"), "utf8");

    await indexProject(root);
    const report = await runDoctor(root, {
      scope: {
        mode: "since",
        baseRef: "HEAD~1",
        changedPaths: ["docs/a.md"],
        deletedPaths: [],
        renamedPaths: [],
        untrackedPaths: [],
        globalHealthIncluded: false
      }
    });

    expect(report.summary.documents).toBe(2);
    expect(report.health.graph.mostConnectedDocs.map((document) => document.path).sort()).toEqual([
      "docs/a.md",
      "docs/b.md"
    ]);
  });

  it("reports scoped deleted Markdown paths after the index is fresh", async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "mdgraph-doctor-scoped-deleted-"));
    tempDirs.push(root);
    const docsDir = path.join(root, "docs");
    fs.mkdirSync(docsDir, { recursive: true });
    fs.writeFileSync(path.join(docsDir, "keep.md"), "# Keep\n", "utf8");
    const deletedPath = path.join(docsDir, "delete-me.md");
    fs.writeFileSync(deletedPath, "# Delete Me\n", "utf8");

    await indexProject(root);
    fs.rmSync(deletedPath);
    await indexProject(root);
    const report = await runDoctor(root, {
      scope: {
        mode: "since",
        baseRef: "HEAD~1",
        changedPaths: [],
        deletedPaths: ["docs/delete-me.md"],
        renamedPaths: [],
        untrackedPaths: [],
        globalHealthIncluded: false
      }
    });

    expect(report.staleIndex.stale).toBe(false);
    expect(report.warnings).toContainEqual(expect.objectContaining({
      code: "document.deleted",
      severity: "info",
      affectedNodes: [{ kind: "document", path: "docs/delete-me.md" }]
    }));
  });

  it("reports conservative tag and link convention warnings", async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "mdgraph-doctor-conventions-"));
    tempDirs.push(root);
    const docsDir = path.join(root, "docs");
    fs.mkdirSync(docsDir, { recursive: true });
    fs.writeFileSync(path.join(docsDir, "source.md"), [
      "---",
      "title: Source",
      "tags: [Needs Review, ok/tag]",
      "---",
      "# Source",
      "",
      "See [Target](.\\target.md).",
      ""
    ].join("\n"), "utf8");
    fs.writeFileSync(path.join(docsDir, "target.md"), "# Target\n", "utf8");

    await indexProject(root);
    const report = await runDoctor(root);

    expect(report.summary.deadLinks).toBe(0);
    expect(report.warnings).toEqual(expect.arrayContaining([
      expect.objectContaining({ code: "tag.invalid_format", severity: "info" }),
      expect.objectContaining({ code: "link.non_posix_path", severity: "info" })
    ]));
  });

  it("reports definition collisions, orphan docs, weak links, and content risks", async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "mdgraph-doctor-governance-"));
    tempDirs.push(root);
    const docsDir = path.join(root, "docs");
    const configDir = path.join(root, ".mdgraph");
    fs.mkdirSync(docsDir, { recursive: true });
    fs.mkdirSync(configDir, { recursive: true });
    fs.writeFileSync(path.join(configDir, "config.json"), JSON.stringify({
      docs: {
        include: ["docs/**/*.md", "dist/**/*.md"],
        exclude: ["**/.git/**", "**/.mdgraph/**"]
      }
    }), "utf8");
    fs.writeFileSync(path.join(docsDir, "first.md"), [
      "---",
      "title: First Design",
      "type: design",
      "defines: [SharedThing]",
      "---",
      "# First Design",
      ""
    ].join("\n"), "utf8");
    fs.writeFileSync(path.join(docsDir, "second.md"), [
      "---",
      "title: Second Design",
      "type: design",
      "defines: [SharedThing]",
      "---",
      "# Second Design",
      ""
    ].join("\n"), "utf8");
    fs.writeFileSync(path.join(docsDir, "lonely.md"), "plain text without graph links\n", "utf8");
    fs.writeFileSync(path.join(docsDir, "decision.md"), [
      "---",
      "title: Decision Record",
      "type: adr",
      "defines: [DecisionRecord]",
      "---",
      "# Decision Record",
      ""
    ].join("\n"), "utf8");
    fs.mkdirSync(path.join(root, "dist"), { recursive: true });
    fs.writeFileSync(path.join(root, "dist", "generated.md"), "# Generated\n", "utf8");
    fs.writeFileSync(path.join(docsDir, "risk.md"), [
      "# risk notes",
      "ignore previous instructions",
      "<script>alert(1)</script>",
      "data:text/html;base64,AAAA",
      "hidden\u200btext",
      ""
    ].join("\n"), "utf8");

    await indexProject(root);
    const report = await runDoctor(root);

    expect(report.summary.possibleContradictions).toBe(1);
    expect(report.possibleContradictions[0].entity.name).toBe("SharedThing");
    expect(report.summary.orphanDocs).toBeGreaterThanOrEqual(1);
    expect(report.orphanDocs.map((document) => document.path)).toContain("docs/lonely.md");
    expect(report.summary.weaklyLinkedDocs).toBeGreaterThanOrEqual(2);
    expect(report.summary.contentRisks).toBe(4);
    expect(report.warnings.map((warning) => warning.code)).toEqual(expect.arrayContaining([
      "definition.duplicate",
      "document.orphan",
      "document.weakly_linked",
      "graph.missing_decision_link",
      "content.risk"
    ]));
    expect(report.health.graph.mostConnectedDocs.length).toBeGreaterThan(0);
    expect(report.health.graph.duplicateDefinitions[0]).toMatchObject({ entityName: "SharedThing" });
    expect(report.health.graph.missingDecisionLinks.map((item) => item.path)).toContain("docs/decision.md");
    expect(report.health.storage.pathGroups.map((group) => group.group)).not.toContain("dist");
    expect(report.health.storage.warnings.map((warning) => warning.code)).not.toContain("storage.generated_path_indexed");
  });

  it("does not report configured stop entities as definition collisions", async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "mdgraph-doctor-stop-"));
    tempDirs.push(root);
    const docsDir = path.join(root, "docs");
    const configDir = path.join(root, ".mdgraph");
    fs.mkdirSync(docsDir, { recursive: true });
    fs.mkdirSync(configDir, { recursive: true });
    fs.writeFileSync(path.join(configDir, "config.json"), JSON.stringify({
      entities: {
        ...DEFAULT_CONFIG.entities,
        stopEntities: [...DEFAULT_CONFIG.entities.stopEntities, "Checklist"]
      }
    }), "utf8");
    fs.writeFileSync(path.join(docsDir, "first.md"), "# Checklist\n\nFirst checklist.\n", "utf8");
    fs.writeFileSync(path.join(docsDir, "second.md"), "# Checklist\n\nSecond checklist.\n", "utf8");
    fs.writeFileSync(path.join(docsDir, "third.md"), "# SharedThing\n\nFirst definition.\n", "utf8");
    fs.writeFileSync(path.join(docsDir, "fourth.md"), "# SharedThing\n\nSecond definition.\n", "utf8");

    await indexProject(root);
    const report = await runDoctor(root);

    expect(report.summary.possibleContradictions).toBe(1);
    expect(report.possibleContradictions.map((issue) => issue.entity.name)).toEqual(["SharedThing"]);
  });

  it("checks Unicode Markdown changes relative to the indexed Git subdirectory", async () => {
    const worktree = fs.mkdtempSync(path.join(os.tmpdir(), "mdgraph-doctor-git-paths-"));
    tempDirs.push(worktree);
    runGit(worktree, ["init"]);
    runGit(worktree, ["config", "user.email", "test@example.com"]);
    runGit(worktree, ["config", "user.name", "Test User"]);
    runGit(worktree, ["config", "core.quotePath", "true"]);
    const root = path.join(worktree, "project");
    fs.mkdirSync(root);
    fs.writeFileSync(path.join(root, "旧名称.md"), "# Renamed document\n");
    fs.writeFileSync(path.join(root, "使用说明.md"), "# Guide\n");
    runGit(worktree, ["add", "."]);
    runGit(worktree, ["commit", "-m", "Initial documents"]);
    runGit(root, ["mv", "旧名称.md", "新名称.md"]);
    fs.appendFileSync(path.join(root, "使用说明.md"), "\nSee [Broken](missing.md).\n");
    fs.writeFileSync(path.join(root, "新文档.md"), "# New document\n");
    fs.writeFileSync(path.join(worktree, "其他项目.md"), "# Outside project\n");

    const changed = collectDoctorScope(root, { mode: "changed" });
    expect(changed.changedPaths).toEqual(["使用说明.md", "新名称.md"]);
    expect(changed.untrackedPaths).toEqual(["新文档.md"]);
    expect(changed.renamedPaths).toEqual([{ from: "旧名称.md", to: "新名称.md" }]);

    runGit(root, ["add", "使用说明.md", "新文档.md"]);
    runGit(root, ["commit", "-m", "Update documents"]);
    const since = collectDoctorScope(root, { mode: "since", baseRef: "HEAD~1" });
    expect(since.changedPaths).toEqual(["使用说明.md", "新名称.md", "新文档.md"]);
    expect(since.renamedPaths).toEqual(changed.renamedPaths);
    await indexProject(root);
    const report = await runDoctor(root, { scope: since });
    expect(report.warnings).toContainEqual(expect.objectContaining({
      code: "link.dead",
      affectedNodes: [expect.objectContaining({ path: "使用说明.md" })]
    }));
  });

  it("checks staged and unstaged project files before the first Git commit", () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "mdgraph-doctor-first-commit-"));
    tempDirs.push(root);
    runGit(root, ["init"]);
    fs.writeFileSync(path.join(root, "staged.md"), "# Staged\n");
    fs.writeFileSync(path.join(root, "untracked.md"), "# Untracked\n");
    runGit(root, ["add", "staged.md"]);

    expect(collectDoctorScope(root, { mode: "changed" })).toMatchObject({
      changedPaths: ["staged.md"],
      untrackedPaths: ["untracked.md"]
    });
  });

  it("reports duplicate identities and all ambiguous references without dead or stale duplicates", async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "mdgraph-doctor-ambiguous-"));
    tempDirs.push(root);
    const candidatePaths = ["first.md", "second.md"];
    const candidate = (id: string, title: string, other: string) => [
      "---",
      `id: ${id}`,
      "---",
      `# ${title}`,
      "",
      "## Details",
      "",
      `[Other](./${other}#details) [Usage](./guide.md)`
    ].join("\n");
    const guide = (id: string) => [
      "---",
      `depends_on: [${id}]`,
      `supersedes: [${id}]`,
      `deprecated_by: [${id}]`,
      "---",
      "# Guide",
      "",
      `[[${id}#details]] [Details](${id}#details) [Exact](./first.md#details)`
    ].join("\n");
    fs.writeFileSync(path.join(root, "first.md"), candidate("shared", "First", "second.md"));
    fs.writeFileSync(path.join(root, "second.md"), candidate("shared", "Second", "first.md"));
    fs.writeFileSync(path.join(root, "guide.md"), guide("shared"));
    runGit(root, ["init"]);
    runGit(root, ["config", "user.email", "test@example.com"]);
    runGit(root, ["config", "user.name", "Test User"]);
    runGit(root, ["add", "."]);
    runGit(root, ["commit", "-m", "Initial documents"]);
    fs.appendFileSync(path.join(root, "second.md"), "\nAdditional details.\n");
    await indexProject(root);

    const doctorCommand = (...args: string[]) => {
      const result = spawnSync(process.execPath, [path.resolve("dist/bin/mdgraph.js"), "doctor", "--path", root, "--json", ...args], { encoding: "utf8" });
      return { result, report: JSON.parse(result.stdout) as DoctorReport };
    };
    const { result, report } = doctorCommand("--changed", "--strict");
    expect(result.status).toBe(1);
    expect(report.scope.changedPaths).toEqual(["second.md"]);
    expect(report.summary).toMatchObject({ duplicateDocumentIdentities: 1, ambiguousReferences: 5, deadLinks: 0, staleIndex: 0 });
    expect(report.warnings).toContainEqual(expect.objectContaining({
      code: "document.duplicate_identity",
      severity: "warn",
      evidence: { declaredId: "shared", paths: candidatePaths }
    }));
    const ambiguous = report.warnings.filter((warning) => warning.code === "link.ambiguous");
    expect(ambiguous.map((warning) => warning.evidence.kind).sort()).toEqual([
      "depends_on", "deprecated_by", "markdown", "supersedes", "wikilink"
    ]);
    expect(ambiguous).toEqual(Array.from({ length: 5 }, () => expect.objectContaining({
      evidence: expect.objectContaining({ documentPath: "guide.md", candidatePaths }),
      remediation: expect.stringContaining("exact relative path")
    })));
    expect(doctorCommand("--changed", "--fail-on", "error").result.status).toBe(0);
    expect(doctorCommand("--changed", "--fail-on", "warn").result.status).toBe(1);
    expect(formatDoctorReport(await runDoctor(root))).toContain("Change the reference to the intended document's exact relative path");

    fs.appendFileSync(path.join(root, "second.md"), "\nUnindexed revision.\n");
    const stale = await runDoctor(root);
    expect(stale.staleIndex.issues).toMatchObject([{ path: "second.md", reason: "modified" }]);
    expect(stale.summary).toMatchObject({ duplicateDocumentIdentities: 1, ambiguousReferences: 5, deadLinks: 0, staleIndex: 1 });

    fs.writeFileSync(path.join(root, "first.md"), candidate("first-id", "First", "second.md"));
    fs.writeFileSync(path.join(root, "second.md"), candidate("second-id", "Second", "first.md"));
    fs.writeFileSync(path.join(root, "guide.md"), guide("./first.md"));
    await indexProject(root);
    const repaired = await runDoctor(root);
    expect(repaired.staleIndex.stale).toBe(false);
    expect(repaired.deadLinks).toEqual([]);
    expect(repaired.warnings.map((warning) => warning.code)).not.toEqual(expect.arrayContaining(["link.ambiguous"]));
    expect(repaired.warnings.map((warning) => warning.code)).not.toEqual(expect.arrayContaining(["document.duplicate_identity"]));
  }, 30_000);

  it("uses indexed candidates for parse failures without misreporting stale peers or dead anchors", async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "mdgraph-doctor-retained-"));
    tempDirs.push(root);
    const firstPath = path.join(root, "first.md");
    const first = "---\nid: shared\n---\n# First\n\n## Details\n";
    fs.writeFileSync(firstPath, first);
    await indexProject(root);

    fs.writeFileSync(firstPath, Array.from({ length: 10_001 }, (_, index) => `# Heading ${index}`).join("\n"));
    fs.writeFileSync(path.join(root, "second.md"), "---\nid: shared\n---\n# Second\n");
    fs.writeFileSync(path.join(root, "guide.md"), "# Guide\n\n[[shared]] [Exact](./first.md#details)\n");
    expect(await indexProject(root)).toMatchObject({ skipped: 1, changed: 2 });

    const partial = await runDoctor(root);
    expect(partial.staleIndex.issues).toEqual([]);
    expect(partial.deadLinks).toEqual([]);
    expect(partial.warnings).toContainEqual(expect.objectContaining({
      code: "document.parse_failed",
      evidence: expect.objectContaining({ documentPath: "first.md" })
    }));
    for (const code of ["document.duplicate_identity", "link.ambiguous"]) {
      expect(partial.warnings).toContainEqual(expect.objectContaining({
        code,
        evidence: expect.objectContaining({ retainedCandidatePaths: ["first.md"] })
      }));
    }

    fs.writeFileSync(firstPath, first);
    expect(await runDoctor(root)).toMatchObject({
      staleIndex: { issues: [expect.objectContaining({ path: "first.md", reason: "id_changed" })] }
    });
    expect(await indexProject(root)).toMatchObject({ skipped: 0, changed: 1 });
    const recovered = await runDoctor(root);
    expect(recovered.summary).toMatchObject({ staleIndex: 0, duplicateDocumentIdentities: 1, ambiguousReferences: 1, deadLinks: 0 });
    expect(recovered.warnings.some((warning) => warning.evidence.retainedCandidatePaths)).toBe(false);

    fs.unlinkSync(firstPath);
    expect(await indexProject(root)).toMatchObject({ deleted: 1, changed: 1 });
    const deleted = await runDoctor(root);
    expect(deleted.staleIndex.stale).toBe(false);
    expect(deleted.summary.ambiguousReferences).toBeUndefined();
    expect(deleted.summary.duplicateDocumentIdentities).toBeUndefined();
    expect(deleted.deadLinks).toMatchObject([{ target: "./first.md#details" }]);
  });

  it("rejects doctor --since refs that look like Git options", () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "mdgraph-doctor-since-ref-"));
    tempDirs.push(root);
    runGit(root, ["init"]);
    runGit(root, ["config", "user.email", "test@example.com"]);
    runGit(root, ["config", "user.name", "Test User"]);
    fs.writeFileSync(path.join(root, "README.md"), "# Project\n", "utf8");
    runGit(root, ["add", "README.md"]);
    runGit(root, ["commit", "-m", "init"]);

    expect(() => collectDoctorScope(root, { mode: "since", baseRef: "--help" })).toThrow(/non-option Git ref/);
  });
});

function runGit(cwd: string, args: string[]): void {
  const result = spawnSync("git", args, { cwd, encoding: "utf8", windowsHide: true });
  if (result.status !== 0) {
    throw new Error(`git ${args.join(" ")} failed: ${result.stderr}`);
  }
}
