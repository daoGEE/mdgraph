import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createGraphBundle, sourceSnapshot, verifyGraphBundle } from "../src/bundle/bundle.js";
import { loadConfig } from "../src/config/load-config.js";
import { openDatabase, openExistingDatabase } from "../src/db/connection.js";
import { GraphRepository } from "../src/db/repositories.js";
import { createDatabase } from "../src/db/sqlite-adapter.js";
import { indexProject } from "../src/indexer.js";
import { formatReport, generateReport } from "../src/reporting/report.js";
import { createAlphaFixtureDocs, createFixtureDocs } from "./fixtures.js";

let tempDirs: string[] = [];

afterEach(() => {
  for (const dir of tempDirs) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
  tempDirs = [];
});

describe("schema metadata", () => {
  it("records current schema metadata and marks missing metadata on existing databases as legacy", async () => {
    const root = makeTempRoot("mdgraph-schema-metadata-");
    createFixtureDocs(root);
    await indexProject(root);

    const current = new GraphRepository(openExistingDatabase(root));
    try {
      expect(current.schemaMetadata().schemaVersion).toBe(1);
      expect(current.schemaMetadata().baseline).toBe("current");
    } finally {
      current.close();
    }

    const db = openDatabase(root);
    try {
      db.exec("DROP TABLE schema_metadata; DROP TABLE schema_migrations;");
    } finally {
      db.close();
    }

    const legacy = new GraphRepository(openExistingDatabase(root));
    try {
      expect(legacy.schemaMetadata().schemaVersion).toBe(1);
      expect(legacy.schemaMetadata().baseline).toBe("legacy");
    } finally {
      legacy.close();
    }
  });

  it("refuses future schema versions before applying schema", async () => {
    const root = makeTempRoot("mdgraph-schema-future-");
    createFixtureDocs(root);
    await indexProject(root);

    const db = openDatabase(root);
    try {
      db.prepare("UPDATE schema_metadata SET value = ? WHERE key = 'schema_version'").run("999");
    } finally {
      db.close();
    }

    expect(() => openExistingDatabase(root)).toThrow(/schema version 999/);
  });
});

describe("bundle and report", () => {
  it("computes deterministic source hashes without document content", async () => {
    const root = makeTempRoot("mdgraph-source-hash-");
    createFixtureDocs(root);
    await indexProject(root);

    const repository = new GraphRepository(openExistingDatabase(root));
    try {
      const docs = repository.allDocuments().map((document) => ({ path: document.path, hash: document.hash })).reverse();
      const first = sourceSnapshot(loadConfig(root), docs);
      const second = sourceSnapshot(loadConfig(root), [...docs].reverse());
      expect(first.sourceHash).toBe(second.sourceHash);
      expect(JSON.stringify(first)).not.toContain("AuthService");
      expect(first.documents.map((document) => document.path)).toEqual([...first.documents.map((document) => document.path)].sort());
    } finally {
      repository.close();
    }
  });

  it("creates and verifies a private directory bundle", async () => {
    const root = makeTempRoot("mdgraph-bundle-");
    createFixtureDocs(root);
    await indexProject(root);

    const created = await createGraphBundle(root);
    expect(fs.existsSync(path.join(created.bundleDir, "manifest.json"))).toBe(true);
    expect(fs.existsSync(path.join(created.bundleDir, "graph.db"))).toBe(true);
    expect(fs.existsSync(path.join(created.bundleDir, "config.json"))).toBe(true);
    expect(created.manifest.visibility).toBe("private");
    expect(JSON.stringify(created.manifest)).not.toContain(root);

    const verified = verifyGraphBundle(created.bundleDir, { projectRoot: root });
    expect(verified.valid).toBe(true);
    expect(verified.errors).toEqual([]);
    expect(verified.freshness.state).toBe("fresh");
    expect(verified.manifest?.sourceHash).toBe(created.manifest.sourceHash);
  });

  it("includes committed WAL changes while another reader holds an older snapshot", async () => {
    const root = makeTempRoot("mdgraph-bundle-wal-");
    createFixtureDocs(root);
    await indexProject(root);
    const reader = openDatabase(root, { createIfMissing: false, applySchema: false });
    try {
      reader.exec("BEGIN");
      const before = reader.prepare("SELECT count(*) AS count FROM documents").get() as { count: number };
      fs.rmSync(path.join(root, "docs", "auth-v2-design.md"));
      fs.writeFileSync(path.join(root, "docs", "fresh.md"), "# Fresh\n\nFreshBundleMarker\n");
      fs.writeFileSync(path.join(root, "docs", "second.md"), "# Second\n");
      await indexProject(root);
      expect(reader.prepare("SELECT count(*) AS count FROM documents").get()).toEqual(before);

      vi.setSystemTime(new Date("2026-01-01T00:00:00Z"));
      const first = await createGraphBundle(root);
      const second = await createGraphBundle(root);
      expect(first.bundleDir).not.toBe(second.bundleDir);
      expect(first.manifest.createdAt).toBe(second.manifest.createdAt);
      expect(first.manifest.counts.documents).toBe(before.count + 1);
      expect(verifyGraphBundle(first.bundleDir, { projectRoot: root })).toMatchObject({
        valid: true, freshness: { state: "fresh" }
      });
      expect(verifyGraphBundle(second.bundleDir).valid).toBe(true);

      const snapshot = createDatabase(path.join(first.bundleDir, "graph.db"));
      try {
        snapshot.exec("INSERT INTO chunks_fts(chunks_fts, rank) VALUES('integrity-check', 1)");
        expect(snapshot.prepare("SELECT rowid FROM chunks_fts WHERE chunks_fts MATCH 'FreshBundleMarker'").all()).toHaveLength(1);
      } finally {
        snapshot.close();
      }
    } finally {
      reader.close();
      vi.useRealTimers();
    }
  }, 15000);

  it("reports corrupted bundle artifacts as invalid", async () => {
    const root = makeTempRoot("mdgraph-bundle-corrupt-");
    createFixtureDocs(root);
    await indexProject(root);

    const created = await createGraphBundle(root);
    fs.writeFileSync(path.join(created.bundleDir, "config.json"), "{\"docs\":{\"include\":[\"other/**/*.md\"]}}\n", "utf8");

    const verified = verifyGraphBundle(created.bundleDir, { projectRoot: root });
    expect(verified.valid).toBe(false);
    expect(verified.errors.some((error) => error.includes("configHash"))).toBe(true);
  });

  it("returns verification errors for malformed and unreadable report entries", async () => {
    const root = makeTempRoot("mdgraph-bundle-report-errors-");
    createFixtureDocs(root);
    await indexProject(root);
    const created = await createGraphBundle(root);
    const report = created.manifest.reports!["status-storage"];
    const newPath = "..status-storage.json";
    fs.renameSync(path.join(created.bundleDir, report.path), path.join(created.bundleDir, newPath));
    const reports = { "status-storage": { ...report, path: newPath } };
    const writeManifest = (extraReports: Record<string, unknown>) => {
      fs.writeFileSync(created.manifestPath, JSON.stringify({ ...created.manifest, reports: { ...reports, ...extraReports } }));
    };

    writeManifest({});
    expect(verifyGraphBundle(created.bundleDir).valid).toBe(true);

    writeManifest({ malformed: null, directory: { path: "reports", sha256: "unused" } });
    const result = verifyGraphBundle(created.bundleDir);
    expect(result.valid).toBe(false);
    expect(result.errors).toEqual([
      expect.stringContaining("Invalid report entry for malformed"),
      expect.stringContaining("Failed to read report directory")
    ]);
  });

  it("verifies missing bundle databases without creating replacement files", async () => {
    const root = makeTempRoot("mdgraph-bundle-missing-db-");
    createFixtureDocs(root);
    await indexProject(root);

    const created = await createGraphBundle(root);
    const graphPath = path.join(created.bundleDir, "graph.db");
    fs.rmSync(graphPath);

    const verified = verifyGraphBundle(created.bundleDir, { projectRoot: root });
    expect(verified.valid).toBe(false);
    expect(verified.errors).toContain("Missing graph.db.");
    expect(fs.existsSync(graphPath)).toBe(false);
  });

  it("generates a baseline report with eval and bundle summaries", async () => {
    const root = makeTempRoot("mdgraph-report-");
    createAlphaFixtureDocs(root);
    await indexProject(root);
    const created = await createGraphBundle(root);

    const report = await generateReport(root, { eval: true, bundle: created.bundleDir });
    expect(report.indexed).toBe(true);
    expect(report.counts?.documents).toBeGreaterThan(0);
    expect(report.schema?.schemaVersion).toBe(1);
    expect(report.doctor?.summary.documents).toBe(report.counts?.documents);
    expect(report.eval?.summary.cases).toBeGreaterThan(0);
    expect(report.bundle?.valid).toBe(true);
    expect(report.trend.state).toBe("first_run");
  });

  it("includes bundle verification errors in a text report without a local index", async () => {
    const root = makeTempRoot("mdgraph-report-unindexed-");
    const bundle = path.join(root, "incomplete-bundle");
    fs.mkdirSync(bundle);

    const report = await generateReport(root, { bundle });

    expect(report.indexed).toBe(false);
    expect(report.bundle?.valid).toBe(false);
    expect(formatReport(report)).toContain("Bundle: invalid");
    expect(formatReport(report)).toContain("Missing manifest.json.");
  });
});

function makeTempRoot(prefix: string): string {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(root);
  return root;
}
