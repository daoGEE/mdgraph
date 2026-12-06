import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { openDatabase, openExistingDatabase, readSchemaMetadata } from "../src/db/connection.js";
import { GraphRepository } from "../src/db/repositories.js";
import { createDatabase } from "../src/db/sqlite-adapter.js";
import { indexProject } from "../src/indexer.js";
import { registerEmbeddingProvider } from "../src/semantic/provider-registry.js";
import { createFixtureDocs } from "./fixtures.js";
import { buildGraphRecords } from "../src/extraction/graph-builder.js";
import * as markdownParser from "../src/parser/markdown-parser.js";
import { parseMarkdownDocument } from "../src/parser/markdown-parser.js";
import { databasePath, loadConfig } from "../src/config/load-config.js";

const roots: string[] = [];

afterEach(() => {
  for (const root of roots.splice(0)) fs.rmSync(root, { recursive: true, force: true });
});

function emptyProject(): string {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "mdgraph-index-consistency-"));
  roots.push(root);
  return root;
}

function fixtureRoot(): string {
  const root = emptyProject();
  createFixtureDocs(root);
  return root;
}

describe("index consistency", () => {
  it("opens a complete index during a write transaction without changing schema metadata", async () => {
    const root = emptyProject();
    fs.writeFileSync(path.join(root, "README.md"), "# Original\n");
    await indexProject(root);
    const writer = openExistingDatabase(root);
    try {
      const metadata = readSchemaMetadata(writer);
      const dataVersion = writer.pragma("data_version", { simple: true });
      writer.exec("BEGIN IMMEDIATE; UPDATE documents SET title = 'Pending'");
      try {
        const reader = openExistingDatabase(root);
        try {
          expect(reader.prepare("SELECT title FROM documents").get()).toEqual({ title: "Original" });
          expect(readSchemaMetadata(reader)).toEqual(metadata);
        } finally {
          reader.close();
        }
      } finally {
        writer.exec("ROLLBACK");
      }
      expect(writer.pragma("data_version", { simple: true })).toBe(dataVersion);
    } finally {
      writer.close();
    }
  }, 10_000);

  it("updates the metadata timestamp once after migrating an existing FTS table", async () => {
    const root = emptyProject();
    fs.writeFileSync(path.join(root, "README.md"), "# Existing\n\nIndexed text\n");
    await indexProject(root);
    const original = openExistingDatabase(root);
    try {
      original.exec(`
        UPDATE schema_metadata SET value = '2000-01-01T00:00:00.000Z' WHERE key = 'updated_at';
        UPDATE schema_metadata SET value = 'original' WHERE key = 'created_by_version';
        DROP TABLE chunks_fts;
        CREATE VIRTUAL TABLE chunks_fts USING fts5(content);
      `);
    } finally {
      original.close();
    }

    const migrated = openExistingDatabase(root);
    try {
      const metadata = readSchemaMetadata(migrated);
      expect(metadata).toMatchObject({ baseline: "current", createdByVersion: "original", schemaVersion: 1 });
      expect(metadata.updatedAt).not.toBe("2000-01-01T00:00:00.000Z");
      expect(migrated.prepare("SELECT rowid FROM chunks_fts WHERE chunks_fts MATCH 'Indexed'").get()).toBeDefined();
      const dataVersion = migrated.pragma("data_version", { simple: true });
      const reader = openExistingDatabase(root);
      try {
        expect(readSchemaMetadata(reader)).toEqual(metadata);
        expect(migrated.pragma("data_version", { simple: true })).toBe(dataVersion);
      } finally {
        reader.close();
      }
    } finally {
      migrated.close();
    }
  });

  it("finishes incremental indexing while a reader holds an earlier WAL snapshot", async () => {
    const root = emptyProject();
    const markdown = path.join(root, "README.md");
    fs.writeFileSync(markdown, "# Original\n");
    await indexProject(root);
    const reader = openExistingDatabase(root);
    try {
      reader.exec("BEGIN");
      try {
        expect(reader.prepare("SELECT title FROM documents").get()).toEqual({ title: "Original" });
        fs.writeFileSync(markdown, "# Revised\n");
        const start = performance.now();
        const result = await indexProject(root);
        expect(performance.now() - start).toBeLessThan(4_000);
        expect(result.mode).toBe("incremental");
        expect(result.changed).toBe(1);
        expect(reader.prepare("SELECT title FROM documents").get()).toEqual({ title: "Original" });
      } finally {
        reader.exec("ROLLBACK");
      }
      expect(reader.prepare("SELECT title FROM documents").get()).toEqual({ title: "Revised" });
      await indexProject(root, { full: true });
      expect(fs.statSync(path.join(root, ".mdgraph", "graph.db-wal")).size).toBe(0);
    } finally {
      reader.close();
    }
  }, 15_000);

  it("reconciles optional entity, edge and source metadata without binding internal objects to SQL", async () => {
    const root = fixtureRoot();
    await indexProject(root);
    const parsed = fs.readdirSync(path.join(root, "docs")).map((name) => parseMarkdownDocument(root, path.join(root, "docs", name)));
    const records = buildGraphRecords(parsed, loadConfig(root));
    for (const record of [...records.entities, ...records.sourceRefs, ...records.edges]) record.metadata = { note: "updated provenance" };
    const repository = new GraphRepository(openDatabase(root));
    try {
      repository.replaceDocuments({ documents: [], sections: [], entities: [], sourceRefs: [], edges: [], chunks: [], vectors: [] }, [], [], records);
      expect(repository.allEntities()[0].metadata).toEqual({ note: "updated provenance" });
      expect(repository.allSourceRefs()[0].metadata).toEqual({ note: "updated provenance" });
      expect(repository.allEdges()[0].metadata).toEqual({ note: "updated provenance" });
    } finally { repository.close(); }
  });
  it("treats extraction settings as rebuild inputs but ignores query-only settings", async () => {
    const root = fixtureRoot();
    fs.writeFileSync(path.join(root, "docs", "stop-entity.md"), "# Stop Entity\n\n`TransientWatcherEntity` is only an inline reference.\n", "utf8");
    await indexProject(root);
    const configPath = path.join(root, ".mdgraph", "config.json");
    fs.mkdirSync(path.dirname(configPath), { recursive: true });
    fs.writeFileSync(configPath, JSON.stringify({ search: { defaultLimit: 3 } }), "utf8");
    expect((await indexProject(root)).mode).toBe("incremental");

    fs.writeFileSync(configPath, JSON.stringify({ entities: { stopEntities: ["TransientWatcherEntity"] } }), "utf8");
    expect((await indexProject(root)).mode).toBe("full");
    const repository = new GraphRepository(openDatabase(root));
    try {
      expect(repository.allEntities().some((entity) => entity.name === "TransientWatcherEntity")).toBe(false);
    } finally {
      repository.close();
    }
  });

  it("reuses vectors for unchanged chunks across an explicit full rebuild", async () => {
    const root = fixtureRoot();
    await indexProject(root, { semantic: true });
    const db = openDatabase(root);
    const before = db.prepare("SELECT chunk_id, created_at FROM chunk_vectors ORDER BY chunk_id").all();
    db.close();

    await indexProject(root, { semantic: true, full: true });
    const afterDb = openDatabase(root);
    const after = afterDb.prepare("SELECT chunk_id, created_at FROM chunk_vectors ORDER BY chunk_id").all();
    afterDb.close();
    expect(after).toEqual(before);
  });

  it("removes CJK n-grams of deleted content when rebuilding the full-text index", async () => {
    const root = fixtureRoot();
    const target = path.join(root, "docs", "cjk.md");
    fs.writeFileSync(target, "# Heading\n\n一个舊詞需要刪除\n", "utf8");
    await indexProject(root);
    const hits = () => {
      const repository = new GraphRepository(openDatabase(root));
      try {
        return repository.searchChunks("舊詞", 10);
      } finally {
        repository.close();
      }
    };
    expect(hits()).toHaveLength(1);
    fs.writeFileSync(target, "# Heading\n\nReplacement text\n", "utf8");
    await indexProject(root, { full: true });
    expect(hits()).toHaveLength(0);
  });

  it("migrates legacy FTS rows with the current CJK token expansion", async () => {
    const root = fixtureRoot();
    fs.writeFileSync(path.join(root, "docs", "cjk.md"), "# Heading\n\n這裡有中文內容\n");
    await indexProject(root);
    const db = createDatabase(databasePath(root));
    try {
      db.exec(`
        DROP TABLE chunks_fts;
        CREATE VIRTUAL TABLE chunks_fts USING fts5(content);
        INSERT INTO chunks_fts(rowid, content) SELECT rowid, content FROM chunks;
      `);
    } finally {
      db.close();
    }
    const repository = new GraphRepository(openExistingDatabase(root));
    try {
      expect(repository.searchChunks("中文", 10)).toHaveLength(1);
    } finally {
      repository.close();
    }
  });

  it("keeps the legacy vector table available for recovery if a conversion fails", async () => {
    const root = fixtureRoot();
    await indexProject(root);
    const db = createDatabase(databasePath(root));
    try {
      db.exec(`
        DROP TABLE chunk_vectors;
        CREATE TABLE chunk_vectors (
          chunk_id TEXT PRIMARY KEY, provider TEXT, model TEXT,
          dimensions INTEGER, vector_json TEXT, created_at TEXT
        );
        INSERT INTO chunk_vectors VALUES ((SELECT id FROM chunks LIMIT 1), 'local-hash', 'test', 2, 'malformed', '2026-01-01');
      `);
      expect(() => openExistingDatabase(root)).toThrow(SyntaxError);
      expect(db.prepare("SELECT vector_json FROM chunk_vectors").get()).toEqual({ vector_json: "malformed" });
      db.exec("UPDATE chunk_vectors SET vector_json = '[1, 0]'");
    } finally {
      db.close();
    }
    const migrated = openExistingDatabase(root);
    try {
      expect(migrated.prepare("SELECT length(vector_blob) AS bytes FROM chunk_vectors").get()).toEqual({ bytes: 8 });
    } finally {
      migrated.close();
    }
  });

  it("keeps a previous document when its current parse fails", async () => {
    const root = fixtureRoot();
    await indexProject(root);
    const beforeRepository = new GraphRepository(openDatabase(root));
    const beforeDocument = beforeRepository.allDocuments().find((document) => document.path === "docs/auth-v2-design.md")!;
    const beforeEdges = beforeRepository.edgesFromNode(beforeDocument.id);
    beforeRepository.close();

    const target = path.join(root, "docs", "auth-v2-design.md");
    fs.appendFileSync(target, "\nUnparseable edit.\n", "utf8");
    const originalParse = markdownParser.parseMarkdownInput;
    const spy = vi.spyOn(markdownParser, "parseMarkdownInput").mockImplementation((input) => {
      if (input.relativePath === "docs/auth-v2-design.md") {
        throw new Error("Simulated parse failure");
      }
      return originalParse(input);
    });
    try {
      const result = await indexProject(root);
      expect(result.skipped).toBe(1);
    } finally {
      spy.mockRestore();
    }
    const repository = new GraphRepository(openDatabase(root));
    try {
      expect(repository.allDocuments().some((document) => document.path === "docs/auth-v2-design.md")).toBe(true);
      expect(repository.edgesFromNode(beforeDocument.id)).toEqual(beforeEdges);
    } finally {
      repository.close();
    }
  });

  it("reconciles links when an alias becomes ambiguous and restores it when removed", async () => {
    const root = fixtureRoot();
    fs.writeFileSync(path.join(root, "docs", "consumer.md"), "# Consumer\n\n[[Shared]]\n", "utf8");
    fs.writeFileSync(path.join(root, "docs", "first.md"), "# Shared\n", "utf8");
    await indexProject(root);
    const edgeKinds = () => { const r = new GraphRepository(openDatabase(root)); try { const d = r.allDocuments().find((x) => x.path === "docs/consumer.md")!; const section = r.allSections().find((x) => x.documentId === d.id)!; return r.edgesFromNode(section.id).filter((e) => e.kind === "LINKS_TO"); } finally { r.close(); } };
    expect(edgeKinds()).toHaveLength(1);
    fs.writeFileSync(path.join(root, "docs", "second.md"), "# Shared\n", "utf8");
    await indexProject(root);
    expect(edgeKinds()).toHaveLength(0);
    fs.renameSync(path.join(root, "docs", "second.md"), path.join(root, "docs", "second.removed"));
    await indexProject(root);
    expect(edgeKinds()).toHaveLength(1);
  });

  it("restores links after a skipped document returns to its previously indexed content", async () => {
    const root = fixtureRoot();
    const targetPath = path.join(root, "docs", "target.md");
    const targetContent = "# Target\n";
    fs.writeFileSync(targetPath, targetContent);
    await indexProject(root);

    fs.writeFileSync(targetPath, "# Target broken\n");
    fs.writeFileSync(path.join(root, "docs", "consumer.md"), "# Consumer\n\n[Target](target.md)\n");
    const originalParse = markdownParser.parseMarkdownInput;
    const spy = vi.spyOn(markdownParser, "parseMarkdownInput").mockImplementation((input) => {
      if (input.relativePath === "docs/target.md") {
        throw new Error("Simulated parse failure");
      }
      return originalParse(input);
    });
    try {
      expect(await indexProject(root)).toMatchObject({ changed: 1, skipped: 1 });
    } finally {
      spy.mockRestore();
    }

    fs.writeFileSync(targetPath, targetContent);
    expect((await indexProject(root)).skipped).toBe(0);
    const recovered = normalizedGraph(root);
    const target = recovered.documents.find((document) => document.path === "docs/target.md")!;
    expect(recovered.edges).toContainEqual(expect.objectContaining({ kind: "LINKS_TO", toId: target.id }));
    await indexProject(root, { full: true });
    expect(normalizedGraph(root)).toEqual(recovered);
  });

  it("indexes headings whose slugs would collide with generated duplicate suffixes", async () => {
    const root = fixtureRoot();
    fs.writeFileSync(path.join(root, "docs", "headings.md"),
      "# Headings\n\n[Second occurrence](#repeat-3)\n\n## Repeat\n\n## Repeat-2\n\n## Repeat\n\n## Repeat-3\n");
    await indexProject(root);
    const repository = new GraphRepository(openDatabase(root));
    try {
      const document = repository.allDocuments().find((item) => item.path === "docs/headings.md")!;
      const sections = repository.allSections().filter((section) => section.documentId === document.id);
      expect(sections.map((section) => section.anchor)).toEqual(["headings", "repeat", "repeat-2", "repeat-3", "repeat-3-2"]);
      expect(repository.edgesFromNode(sections[0].id)).toContainEqual(expect.objectContaining({
        kind: "LINKS_TO",
        toId: sections[3].id
      }));
    } finally {
      repository.close();
    }
  });

  it("keeps normalized incremental graph equal to full and preserves unchanged edge timestamps", async () => {
    const root = fixtureRoot();
    await indexProject(root);
    const before = new GraphRepository(openDatabase(root));
    const unchanged = before.allDocuments().find((x) => x.path === "docs/redis-cache-design.md")!;
    const beforeEdge = before.edgesFromNode(unchanged.id).find((edge) => edge.kind === "CONTAINS")!;
    before.close();
    fs.appendFileSync(path.join(root, "docs", "auth-v2-design.md"), "\n`IncrementalGraphEntity` is new.\n");
    await indexProject(root);
    const incremental = normalizedGraph(root);
    const after = new GraphRepository(openDatabase(root));
    expect(after.edgesFromNode(unchanged.id).find((edge) => edge.id === beforeEdge.id)?.createdAt).toBe(beforeEdge.createdAt);
    after.close();
    await indexProject(root, { full: true });
    expect(normalizedGraph(root)).toEqual(incremental);
  });

  it("rolls back failed repository writes without advancing index metadata", async () => {
    const root = fixtureRoot();
    await indexProject(root);
    const repository = new GraphRepository(openDatabase(root));
    try {
      const state = repository.indexWriteState();
      const counts = repository.counts();
      expect(() => repository.replaceDocuments({ documents: [], sections: [], entities: [], sourceRefs: [], edges: [], chunks: [{ id: "chunk:bad", documentId: "missing", content: "bad", tokenEstimate: 1, metadata: {} }], vectors: [] }, [], [], undefined, { expectedGeneration: state.generation, extractionFingerprint: "bad" })).toThrow();
      expect(repository.counts()).toEqual(counts);
      expect(repository.indexWriteState()).toEqual(state);
    } finally { repository.close(); }
  });

  it("retries a stale asynchronous embedding snapshot instead of overwriting newer content", async () => {
    const root = fixtureRoot();
    const providerId = `delayed-${Date.now()}`;
    let release!: () => void;
    let firstStarted!: () => void;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    const started = new Promise<void>((resolve) => { firstStarted = resolve; });
    let calls = 0;
    const unregister = registerEmbeddingProvider(providerId, "semantic-model", () => ({ id: providerId, model: "test", dimensions: 2, capability: "semantic-model", locality: "local-service", availability: async () => ({ status: "available" }), embedDocuments: async (inputs) => { if (calls++ === 0) { firstStarted(); await gate; } return inputs.map(() => [1, 0]); }, embedQuery: async () => [1, 0] }));
    try {
      fs.mkdirSync(path.join(root, ".mdgraph"), { recursive: true });
      fs.writeFileSync(path.join(root, ".mdgraph", "config.json"), JSON.stringify({ embedding: { enabled: true, provider: providerId, model: "test", dimensions: 2 } }));
      const slow = indexProject(root);
      await started;
      fs.appendFileSync(path.join(root, "docs", "auth-v2-design.md"), "\n`NewerConcurrentEntity` wins.\n");
      await indexProject(root);
      release();
      await slow;
      const r = new GraphRepository(openDatabase(root));
      try { expect(r.allEntities().some((entity) => entity.name === "NewerConcurrentEntity")).toBe(true); } finally { r.close(); }
    } finally { unregister(); }
  });
});

function normalizedGraph(root: string) { const r = new GraphRepository(openDatabase(root)); try { return { documents: r.allDocuments().map(({ indexedAt, updatedAt, ...x }) => x), entities: r.allEntities().map(({ createdAt, ...x }) => x), sourceRefs: r.allSourceRefs().map(({ createdAt, ...x }) => x), edges: r.allEdges().filter((x) => x.provenance !== "embedding_similarity").map(({ createdAt, ...x }) => x).sort((a, b) => a.id.localeCompare(b.id)) }; } finally { r.close(); } }
