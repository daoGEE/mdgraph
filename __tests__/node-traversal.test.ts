import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { beforeAll, afterAll, expect, it } from "vitest";
import { openExistingDatabase } from "../src/db/connection.js";
import { GraphRepository } from "../src/db/repositories.js";
import { indexProject } from "../src/indexer.js";
import { McpInputError, ToolHandler } from "../src/mcp/tools.js";
import { formatNodeTraversal, readTraversalOptions, traverseNode } from "../src/query/node-traversal.js";

let projectRoot: string;
let repository: GraphRepository;

beforeAll(async () => {
  projectRoot = fs.mkdtempSync(path.join(os.tmpdir(), "mdgraph-node-traversal-"));
  const files = {
    "src/engine.ts": "export const engine = 1;\n",
    "manual.md": "---\nsource_refs: [src/engine.ts]\n---\n# Manual\n\n## Setup\n\nSetup details.\n",
    "guide.md": "# Guide\n\n## Reading\n\nRead the [manual](manual.md).\n\n## Quickstart\n\nRead [setup](manual.md#setup).\n",
    "cycle-a.md": "# Alpha\n\n[Beta](cycle-b.md)\n",
    "cycle-b.md": "# Beta\n\n[Alpha](cycle-a.md)\n",
    "src/anchors.ts": "export const anchors = 1;\n",
    "anchors.md": "---\nsource_refs: [src/anchors.ts]\n---\n# Anchors\n\n## Setup\n\n[Usage](#usage) and [Setup](#setup).\n\n## Usage\n\n[Setup](#setup) and [Examples](#examples).\n\n## Notes\n\n[Examples](#examples).\n\n## Examples\n",
    "tutorial.md": "# Tutorial\n\n[Setup](anchors.md#setup).\n",
  };
  for (const [name, content] of Object.entries(files)) {
    const file = path.join(projectRoot, name);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, content);
  }
  await indexProject(projectRoot);
  repository = new GraphRepository(openExistingDatabase(projectRoot));
});

afterAll(() => {
  repository?.close();
  if (projectRoot) fs.rmSync(projectRoot, { recursive: true, force: true });
});

function traverse(query: string, direction: "in" | "out", depth: number, limit = 50) {
  const node = repository.resolveNode(query);
  if (!node) throw new Error(`Fixture node did not resolve: ${query}`);
  return traverseNode(repository, node, { direction, depth, limit });
}

it("follows incoming source references and both document and anchor links at the requested depth", () => {
  const shallow = traverse("src/engine.ts", "in", 1);
  expect(shallow).toMatchObject({ direction: "in", depth: 1, limit: 50, truncated: false });
  expect(shallow.paths.map((entry) => entry.steps.length)).toEqual([1]);
  const [reference] = shallow.paths[0].steps;
  expect(reference).toMatchObject({
    edgeId: expect.any(String),
    edgeKind: "REFERENCES_SOURCE",
    provenance: "frontmatter",
    confidence: 1,
    fromLabel: "src/engine.ts",
    toLabel: "manual.md",
    traversalDirection: "reverse",
    edgeFromId: reference.toId,
    edgeToId: reference.fromId,
  });

  const deep = traverse("src/engine.ts", "in", 2);
  expect(deep.paths.map((entry) => entry.steps.length)).toEqual([1, 2, 2]);
  const links = deep.paths.flatMap((entry) => entry.steps.slice(1));
  expect(links.map((link) => link.fromLabel).sort()).toEqual(["manual.md", "manual.md#setup"]);
  expect(links.map((link) => link.toLabel).sort()).toEqual(["guide.md#quickstart", "guide.md#reading"]);
  for (const link of links) {
    expect(link).toMatchObject({
      edgeKind: "LINKS_TO",
      provenance: "markdown_link",
      confidence: 0.9,
      traversalDirection: "reverse",
      edgeFromId: link.toId,
      edgeToId: link.fromId,
    });
  }
});

it("follows outbound links from a document's sections and continues through the anchor's document", () => {
  const fromSource = traverse("src/engine.ts", "out", 2);
  expect(fromSource.paths).toEqual([]);

  const result = traverse("guide.md#quickstart", "out", 2);
  expect(result.paths.flatMap(({ steps }) => steps).map(({ edgeKind }) => edgeKind)).not.toContain("CONTAINS");
  expect(result.paths).toContainEqual(expect.objectContaining({
    steps: [
      expect.objectContaining({
        edgeKind: "LINKS_TO",
        fromLabel: "guide.md#quickstart",
        toLabel: "manual.md#setup",
        traversalDirection: "forward",
      }),
      expect.objectContaining({
        edgeKind: "REFERENCES_SOURCE",
        fromLabel: "manual.md",
        toLabel: "src/engine.ts",
        traversalDirection: "forward",
        viaDocument: { id: repository.resolveNode("manual.md")?.id, path: "manual.md" },
      }),
    ],
  }));
  expect(formatNodeTraversal(result)).toContain("via document manual.md");
});

it.each([
  ["out", "anchors.md#setup", "anchors.md#usage", "src/anchors.ts"],
  ["in", "anchors.md#usage", "anchors.md#setup", "tutorial.md#tutorial"],
] as const)("includes distinct same-document sections when traversing %s", (direction, fromLabel, toLabel, external) => {
  const localEdge = expect.objectContaining({
    edgeKind: "LINKS_TO",
    provenance: "markdown_link",
    traversalDirection: direction === "in" ? "reverse" : "forward",
    fromLabel,
    toLabel,
  });
  const viaDocument = { id: repository.resolveNode("anchors.md")?.id, path: "anchors.md" };
  for (const depth of [1, 2]) {
    const document = traverse("anchors.md", direction, depth);
    expect(document.paths).toContainEqual({ steps: [expect.objectContaining({
      fromLabel,
      toLabel,
      viaDocument,
    })] });
    const section = traverse(fromLabel, direction, depth);
    expect(section.paths).toContainEqual({ steps: [localEdge] });
    expect(section.paths.find(({ steps }) => steps[0].toLabel === toLabel)?.steps[0]).not.toHaveProperty("viaDocument");
    const linksAndReferences = section.paths.filter(({ steps }) =>
      steps.length === 2 && steps.at(-1)?.edgeKind !== "DEFINES"
    );
    const expected = [
      { steps: [localEdge, expect.objectContaining({ toLabel: external })] },
      {
        steps: [localEdge, expect.objectContaining({
          fromLabel: direction === "out" ? "anchors.md#notes" : "anchors.md#examples",
          toLabel: direction === "out" ? "anchors.md#examples" : "anchors.md#notes",
          viaDocument,
        })],
      },
    ];
    if (direction === "out") {
      expected.push({
        steps: [localEdge, expect.objectContaining({ fromLabel: toLabel, toLabel: "anchors.md#examples" })],
      });
    }
    expect(linksAndReferences).toEqual(expect.arrayContaining(depth === 1 ? [] : expected));
    expect(linksAndReferences).toHaveLength(depth === 1 ? 0 : expected.length);
    const terminalEdges = section.paths.map(({ steps }) => steps.at(-1)?.edgeId);
    expect(new Set(terminalEdges).size).toBe(terminalEdges.length);
    expect(section.paths.flatMap(({ steps }) => steps).every((step) => step.fromId !== step.toId)).toBe(true);
  }
});

it("returns a deterministic prefix and only reports truncation if an eligible path is omitted", () => {
  const full = traverse("src/engine.ts", "in", 2);
  const capped = traverse("src/engine.ts", "in", 2, 2);
  expect(capped).toMatchObject({ limit: 2, truncated: true, paths: full.paths.slice(0, 2) });
  expect(traverse("src/engine.ts", "in", 2, full.paths.length).truncated).toBe(false);
  expect(traverse("src/engine.ts", "in", 1, 1).truncated).toBe(false);
});

it("does not revisit a document through one of its sections in a cycle", () => {
  for (const direction of ["in", "out"] as const) {
    const result = traverse("cycle-a.md", direction, 6);
    expect(result.truncated).toBe(false);
    const linkPaths = result.paths.filter(({ steps }) => steps.every(({ edgeKind }) => edgeKind === "LINKS_TO"));
    expect(linkPaths).toMatchObject([{ steps: [{ traversalDirection: direction === "in" ? "reverse" : "forward" }] }]);
  }
});

it("preserves the existing node response and opts in with any traversal parameter", () => {
  const handler = new ToolHandler(projectRoot);
  const query = "manual.md";
  const legacy = handler.execute("mdgraph_node", { query });
  expect(legacy.structuredContent).toMatchObject({ node: { kind: "document", card: expect.any(Object) } });
  expect(legacy.structuredContent).not.toHaveProperty("node.traversal");
  expect(readTraversalOptions({})).toBeUndefined();

  const expanded = handler.execute("mdgraph_node", { query, limit: 1 });
  expect(expanded.structuredContent).toMatchObject({
    node: { kind: "document", traversal: traverse(query, "in", 1, 1) },
  });
});

it.each([
  ["direction", "both"],
  ["depth", "2"],
  ["depth", 0],
  ["depth", 1.5],
  ["depth", Number.MAX_SAFE_INTEGER + 1],
  ["limit", 0],
  ["limit", 1.5],
  ["limit", Number.MAX_SAFE_INTEGER + 1],
])("rejects invalid MCP traversal option %s=%s", (field, value) => {
  const handler = new ToolHandler(projectRoot);
  expect(() => handler.execute("mdgraph_node", { query: "manual.md", [field]: value })).toThrow(McpInputError);
});
