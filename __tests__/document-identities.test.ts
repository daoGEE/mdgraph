import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { loadConfig } from "../src/config/load-config.js";
import { openDatabase, openExistingDatabase } from "../src/db/connection.js";
import { GraphRepository } from "../src/db/repositories.js";
import { buildGraphRecords } from "../src/extraction/graph-builder.js";
import { indexProject } from "../src/indexer.js";
import { resolveDocumentIdentities } from "../src/parser/document-identities.js";
import * as markdownParser from "../src/parser/markdown-parser.js";
import { parseMarkdownDocument } from "../src/parser/markdown-parser.js";
import { LinkResolver } from "../src/resolution/link-resolver.js";

const roots: string[] = [];
const shared = "SharedIdentity";

afterEach(() => {
  for (const root of roots.splice(0)) fs.rmSync(root, { recursive: true, force: true });
});

function fixture(): string {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "mdgraph-document-identity-"));
  roots.push(root);
  return root;
}

function write(root: string, name: string, content: string): void {
  fs.writeFileSync(path.join(root, name), content);
}

function sharedTarget(title: string, symbol: string): string {
  return `---\nid: ${shared}\n---\n# ${title}\n\n## Details\n\n\`${symbol}\`\n`;
}

function readGraph(root: string) {
  const repository = new GraphRepository(openExistingDatabase(root));
  try {
    return {
      documents: repository.allDocuments(),
      sections: repository.allSections(),
      edges: repository.allEdges(),
      entities: repository.allEntities()
    };
  } finally {
    repository.close();
  }
}

describe("document identity collisions", () => {
  it("assigns both documents separate sections and keeps only the explicit links on an independently built graph", () => {
    const root = fixture();
    write(root, "first.md", sharedTarget("First", "FirstSymbol"));
    write(root, "second.md", sharedTarget("Second", "SecondSymbol"));
    write(root, "source.md", `---\ndepends_on: [${shared}]\n---\n# Source\n\n[[${shared}]]\n\n[First](first.md#details)\n\n[Second](second.md#details)\n`);
    const parsed = ["first.md", "second.md", "source.md"].map((file) => parseMarkdownDocument(root, path.join(root, file)));
    expect(parsed[0].id).toBe(parsed[1].id);
    const identities = resolveDocumentIdentities(parsed);
    expect(identities.collisions).toEqual([{ declaredId: shared, paths: ["first.md", "second.md"] }]);
    const resolver = new LinkResolver(identities.documents);
    expect(resolver.resolveDocumentRefDetails(shared)).toEqual({ status: "ambiguous", paths: ["first.md", "second.md"] });
    const records = buildGraphRecords(parsed, loadConfig(root));
    expect(records.documents).toHaveLength(3);
    expect(records.documents.every((document) => document.id.startsWith("document:"))).toBe(true);
    expect(new Set(records.documents.map((document) => document.id)).size).toBe(3);
    expect(new Set(records.sections.map((section) => section.id)).size).toBe(records.sections.length);
    expect(records.entities.some((entity) => entity.name === shared)).toBe(false);
    expect(records.edges.filter((edge) => edge.kind === "DEPENDS_ON")).toHaveLength(0);
    const linkedSections = records.edges.filter((edge) => edge.kind === "LINKS_TO").map((edge) => records.sections.find((section) => section.id === edge.toId)!);
    expect(linkedSections).toHaveLength(2);
    expect(linkedSections.every((section) => section.anchor === "details")).toBe(true);
    expect(new Set(linkedSections.map((section) => section.documentId)).size).toBe(2);
    for (const document of records.documents.filter((record) => record.path !== "source.md")) {
      const details = records.sections.find((section) => section.documentId === document.id && section.anchor === "details")!;
      const expectedSymbol = document.path === "first.md" ? "FirstSymbol" : "SecondSymbol";
      const entity = records.entities.find((item) => item.name === expectedSymbol)!;
      expect(records.edges).toContainEqual(expect.objectContaining({ fromId: details.id, toId: entity.id }));
    }
  });

  it("rekeys unchanged documents when a collision appears or clears during incremental indexing", async () => {
    const root = fixture();
    write(root, "first.md", sharedTarget("First", "FirstSymbol"));
    write(root, "source.md", `# Source\n\n[[${shared}]]\n`);
    await indexProject(root);
    const initial = readGraph(root);
    const initialId = initial.documents.find((document) => document.path === "first.md")!.id;
    expect(initial.edges.filter((edge) => edge.kind === "LINKS_TO")).toHaveLength(1);

    write(root, "second.md", sharedTarget("Second", "SecondSymbol"));
    expect(await indexProject(root)).toMatchObject({ mode: "incremental", changed: 2, deleted: 0 });
    const collided = readGraph(root);
    expect(collided.documents.find((document) => document.path === "first.md")!.id).not.toBe(initialId);
    expect(collided.edges.filter((edge) => edge.kind === "LINKS_TO")).toHaveLength(0);

    fs.unlinkSync(path.join(root, "second.md"));
    expect(await indexProject(root)).toMatchObject({ mode: "incremental", changed: 1, deleted: 1 });
    const recovered = readGraph(root);
    expect(recovered.documents.find((document) => document.path === "first.md")!.id).toBe(initialId);
    expect(recovered.edges.filter((edge) => edge.kind === "LINKS_TO")).toContainEqual(expect.objectContaining({ toId: initialId }));
  });

  it("preserves the skipped owner's old document and rejects ambiguous links during partial updates", async () => {
    const root = fixture();
    const first = sharedTarget("First", "FirstSymbol");
    const firstWithLink = `${first}\n[Source](source.md)\n`;
    write(root, "first.md", firstWithLink);
    write(root, "source.md", `---\ndepends_on: [${shared}]\n---\n# Source\n\n[[${shared}]]\n\n[First](first.md#details)\n`);
    await indexProject(root);
    const initial = readGraph(root);
    const original = initial.documents.find((document) => document.path === "first.md")!;
    const source = initial.documents.find((document) => document.path === "source.md")!;
    expect(initial.edges.filter((edge) => edge.kind === "DEPENDS_ON")).toContainEqual(expect.objectContaining({ fromId: source.id, toId: original.id }));
    expect(initial.edges.filter((edge) => edge.kind === "LINKS_TO")).toContainEqual(expect.objectContaining({ toId: original.id }));
    const outgoing = initial.edges.find((edge) => edge.kind === "LINKS_TO" && edge.toId === source.id)!;
    write(root, "first.md", "# Broken First\n");
    write(root, "second.md", sharedTarget("Second", "SecondSymbol"));
    const originalParse = markdownParser.parseMarkdownInput;
    const spy = vi.spyOn(markdownParser, "parseMarkdownInput").mockImplementation((input) => {
      if (input.relativePath === "first.md") {
        throw new Error("Simulated parse failure");
      }
      return originalParse(input);
    });
    try {
      expect(await indexProject(root)).toMatchObject({ changed: 1, skipped: 1 });
    } finally {
      spy.mockRestore();
    }
    const partial = readGraph(root);
    expect(partial.documents).toContainEqual(original);
    expect(partial.documents).toHaveLength(3);
    const details = partial.sections.find((section) => section.documentId === original.id && section.anchor === "details")!;
    expect(partial.edges.filter((edge) => edge.kind === "LINKS_TO")).toContainEqual(expect.objectContaining({ toId: details.id }));
    expect(partial.edges).toContainEqual(outgoing);
    expect(partial.edges.filter((edge) => edge.kind === "LINKS_TO" && edge.toId === original.id)).toHaveLength(0);
    expect(partial.edges.filter((edge) => edge.kind === "DEPENDS_ON")).toHaveLength(0);
    expect(partial.entities.some((entity) => entity.name === shared)).toBe(false);

    write(root, "first.md", firstWithLink);
    expect(await indexProject(root)).toMatchObject({ changed: 1, skipped: 0 });
    const recovered = readGraph(root);
    const recoveredFirst = recovered.documents.find((document) => document.path === "first.md")!;
    expect(recoveredFirst.id).not.toBe(original.id);
    expect(recovered.edges.filter((edge) => edge.kind === "LINKS_TO")).toHaveLength(2);

    fs.unlinkSync(path.join(root, "second.md"));
    expect(await indexProject(root)).toMatchObject({ changed: 1, deleted: 1, skipped: 0 });
    const cleared = readGraph(root);
    expect(cleared.edges.filter((edge) => edge.kind === "LINKS_TO")).toHaveLength(3);
    expect(cleared.edges.filter((edge) => edge.kind === "DEPENDS_ON")).toContainEqual(expect.objectContaining({ fromId: source.id, toId: original.id }));
  });

  it("upgrades an old index containing only the merged document", async () => {
    const root = fixture();
    write(root, "first.md", sharedTarget("First", "FirstSymbol"));
    write(root, "second.md", sharedTarget("Second", "SecondSymbol"));
    const legacy = new GraphRepository(openDatabase(root));
    try {
      const first = parseMarkdownDocument(root, path.join(root, "first.md"));
      legacy.replaceAll(buildGraphRecords([first], loadConfig(root)), { extractionFingerprint: "legacy" });
    } finally {
      legacy.close();
    }
    expect(await indexProject(root)).toMatchObject({ mode: "full", counts: { documents: 2 } });
    expect(readGraph(root).documents.map((document) => document.path)).toEqual(["first.md", "second.md"]);
  });

  it("keeps precise path and ID distinctions for case-only filename differences", async () => {
    const root = fixture();
    write(root, "upper.md", "# Upper\n");
    write(root, "lower.md", "# Lower\n");
    const upper = { ...parseMarkdownDocument(root, path.join(root, "upper.md")), relativePath: "Topic.md" };
    const lower = { ...parseMarkdownDocument(root, path.join(root, "lower.md")), relativePath: "topic.md" };
    const { documents, collisions } = resolveDocumentIdentities([upper, lower]);
    expect(collisions).toEqual([{ paths: ["Topic.md", "topic.md"] }]);
    const resolver = new LinkResolver(documents);
    expect(resolver.resolveDocumentRef("Topic.md")?.documentId).toBe(documents[0].id);
    expect(resolver.resolveDocumentRef("topic.md")?.documentId).toBe(documents[1].id);
    expect(resolver.resolveDocumentRefDetails("topic")).toEqual({ status: "ambiguous", paths: ["Topic.md", "topic.md"] });

    write(root, "Topic.md", "# Upper case path\n");
    if (!fs.existsSync(path.join(root, "topic.md"))) {
      write(root, "topic.md", "# Lower case path\n");
      write(root, "consumer.md", "# Consumer\n\n[Upper](Topic.md)\n\n[Lower](topic.md)\n");
      await indexProject(root);
      const graph = readGraph(root);
      const targetIds = graph.documents.filter((document) => document.path.toLowerCase() === "topic.md").map((document) => document.id);
      expect(new Set(targetIds).size).toBe(2);
      expect(new Set(graph.edges.filter((edge) => edge.kind === "LINKS_TO").map((edge) => edge.toId))).toEqual(new Set(targetIds));
    }
  });
});
