import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { databasePath } from "../config/load-config.js";
import { encodeVectorJsonAsFloat32Blob } from "../semantic/vector-codec.js";
import { ftsIndexContent } from "../utils/fts.js";
import { packageVersion } from "../version.js";
import { createDatabase, type SqliteDatabase } from "./sqlite-adapter.js";

export const CURRENT_SCHEMA_VERSION = 1;

export interface OpenDatabaseOptions {
  createIfMissing?: boolean;
  applySchema?: boolean;
}

export interface SchemaMetadata {
  schemaVersion: number;
  createdByVersion?: string;
  updatedAt?: string;
  baseline: "current" | "legacy";
}

export function openDatabase(projectRoot: string, options: OpenDatabaseOptions = {}): SqliteDatabase {
  const target = databasePath(projectRoot);
  const createIfMissing = options.createIfMissing ?? true;
  const applySchema = options.applySchema ?? true;
  const databaseExisted = fs.existsSync(target);

  if (!createIfMissing && !databaseExisted) {
    throw new Error(`MDGraph database not found at ${target}. Run \`mdgraph index\` first.`);
  }
  if (createIfMissing) {
    fs.mkdirSync(path.dirname(target), { recursive: true });
  }

  let db: SqliteDatabase;
  try {
    db = createDatabase(target);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    throw new Error(`Failed to open MDGraph database at ${target}: ${message}. Use a Node.js build with node:sqlite and FTS5 (Node 22.23.2 or newer is verified), confirm the directory is writable, and run \`mdgraph index\` to rebuild the local index if the database is corrupt.`);
  }
  db.pragma("foreign_keys = ON");
  db.pragma("busy_timeout = 5000");
  if (applySchema) {
    try {
      assertCompatibleExistingSchema(db, target);
      ensureFts5Available(db);
      const hadMetadata = hasSchemaMetadata(db);
      const schemaSql = readSchemaSql();
      const schemaCookie = db.pragma("schema_version", { simple: true });
      db.exec(schemaSql);
      const schemaRepaired = db.pragma("schema_version", { simple: true }) !== schemaCookie;
      const migratedFts = migrateChunkFtsSchema(db, schemaSql);
      const migratedVectors = migrateChunkVectorSchema(db, schemaSql);
      ensureSchemaMetadata(db, { databaseExisted, hadMetadata, schemaChanged: schemaRepaired || migratedFts || migratedVectors });
    } catch (error) {
      db.close();
      throw error;
    }
  }
  return db;
}

function ensureFts5Available(db: SqliteDatabase): void {
  const capability = db.prepare("SELECT sqlite_compileoption_used('ENABLE_FTS5') AS enabled").get() as { enabled: number };
  if (capability.enabled) return;
  try {
    // A runtime can load FTS5 as an extension without the compile-time option.
    // Confirm actual availability before declaring the capability absent.
    db.exec("CREATE VIRTUAL TABLE temp.mdgraph_fts5_probe USING fts5(content); DROP TABLE temp.mdgraph_fts5_probe;");
  } catch (error) {
    if (!(error instanceof Error) || !error.message.includes("no such module: fts5")) throw error;
    throw Object.assign(new Error("SQLite FTS5 is unavailable in this Node.js build. Upgrade to a Node.js build with FTS5, such as the verified Node 22.23.2 runtime, then run `mdgraph index` again.", { cause: error }), { code: "sqlite_fts5_unavailable" });
  }
}

export function openExistingDatabase(projectRoot: string): SqliteDatabase {
  return openDatabase(projectRoot, { createIfMissing: false, applySchema: true });
}

export function openReadOnlyDatabase(projectRoot: string): SqliteDatabase {
  const target = databasePath(projectRoot);
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "mdgraph-read-"));
  const cleanup = () => fs.rmSync(directory, { recursive: true, force: true });
  let db: SqliteDatabase | undefined;
  try {
    const snapshot = path.join(directory, "graph.db");
    copyStableDatabase(target, snapshot);
    db = createDatabase(snapshot, { readOnly: true, onClose: cleanup });
    db.pragma("query_only = ON");
    assertCompatibleExistingSchema(db, target);
    return db;
  } catch (error) {
    if (db) {
      db.close();
    } else {
      cleanup();
    }
    throw error;
  }
}

function copyStableDatabase(source: string, snapshot: string): void {
  // Even a native read-only connection can create WAL coordination files.
  // Keep SQLite's WAL recovery in a private directory, using a fresh snapshot per request.
  const suffixes = ["", "-wal", "-journal"];
  for (let attempt = 0; attempt < 3; attempt += 1) {
    const before = suffixes.map((suffix) => fileSnapshotStamp(source + suffix));
    if (!before[0]) {
      throw new Error(`MDGraph database not found at ${source}. Run \`mdgraph index\` first.`);
    }
    let disappeared = false;
    for (const [index, suffix] of suffixes.entries()) {
      const destination = snapshot + suffix;
      fs.rmSync(destination, { force: true });
      if (!before[index]) continue;
      try {
        fs.copyFileSync(source + suffix, destination, fs.constants.COPYFILE_FICLONE);
        fs.chmodSync(destination, 0o600);
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
        disappeared = true;
        break;
      }
    }
    if (!disappeared && suffixes.every((suffix, index) => fileSnapshotStamp(source + suffix) === before[index])) return;
  }
  throw new Error(`MDGraph database at ${source} was changing while copying the read-only snapshot. Retry after the current index update completes.`);
}

function fileSnapshotStamp(target: string): string | undefined {
  const stat = fs.statSync(target, { bigint: true, throwIfNoEntry: false });
  return stat && [stat.dev, stat.ino, stat.size, stat.mtimeNs, stat.ctimeNs].join(":");
}

function readSchemaSql(): string {
  const currentFile = fileURLToPath(import.meta.url);
  const schemaPath = path.join(path.dirname(currentFile), "schema.sql");
  return fs.readFileSync(schemaPath, "utf8");
}

export function readSchemaMetadata(db: SqliteDatabase): SchemaMetadata {
  const values = schemaMetadataValues(db);
  return {
    schemaVersion: numberValue(values.get("schema_version")),
    createdByVersion: values.get("created_by_version"),
    updatedAt: values.get("updated_at"),
    baseline: values.get("baseline") === "legacy" ? "legacy" : "current"
  };
}

function assertCompatibleExistingSchema(db: SqliteDatabase, target: string): void {
  if (!hasSchemaMetadata(db)) {
    return;
  }
  const metadata = readSchemaMetadata(db);
  if (metadata.schemaVersion > CURRENT_SCHEMA_VERSION) {
    throw new Error(`MDGraph database at ${target} uses schema version ${metadata.schemaVersion}, but this CLI supports schema version ${CURRENT_SCHEMA_VERSION}. Upgrade MDGraph, or rebuild the local index with a compatible version.`);
  }
}

function hasSchemaMetadata(db: SqliteDatabase): boolean {
  const row = db.prepare("SELECT name FROM sqlite_schema WHERE type = 'table' AND name = 'schema_metadata'").get();
  return Boolean(row);
}

function ensureSchemaMetadata(
  db: SqliteDatabase,
  options: { databaseExisted: boolean; hadMetadata: boolean; schemaChanged: boolean }
): void {
  const schemaVersion = String(CURRENT_SCHEMA_VERSION);
  const isComplete = (values: Map<string, string>) => values.get("schema_version") === schemaVersion
    && values.has("created_by_version") && values.has("updated_at") && values.has("baseline");
  if (!options.schemaChanged && isComplete(schemaMetadataValues(db))) return;

  db.transaction(() => {
    const values = schemaMetadataValues(db);
    if (!options.schemaChanged && isComplete(values)) return;
    const baseline = values.get("baseline") ?? (options.databaseExisted && !options.hadMetadata ? "legacy" : "current");
    const upsert = db.prepare("INSERT OR REPLACE INTO schema_metadata (key, value) VALUES (?, ?)");
    upsert.run("schema_version", schemaVersion);
    upsert.run("created_by_version", values.get("created_by_version") ?? packageVersion());
    upsert.run("updated_at", new Date().toISOString());
    upsert.run("baseline", baseline);
  })();
}

function schemaMetadataValues(db: SqliteDatabase): Map<string, string> {
  if (!hasSchemaMetadata(db)) {
    return new Map();
  }
  const rows = db.prepare("SELECT key, value FROM schema_metadata").all() as Array<{ key: string; value: string }>;
  return new Map(rows.map((row) => [row.key, row.value]));
}

function migrateChunkFtsSchema(db: SqliteDatabase, schemaSql: string): boolean {
  const row = db.prepare("SELECT sql FROM sqlite_schema WHERE type = 'table' AND name = 'chunks_fts'").get() as { sql?: string } | undefined;
  if (!row?.sql || isExternalContentChunkFts(row.sql)) {
    return false;
  }

  const migrated = db.transaction(() => {
    const current = db.prepare("SELECT sql FROM sqlite_schema WHERE type = 'table' AND name = 'chunks_fts'").get() as { sql?: string } | undefined;
    if (!current?.sql || isExternalContentChunkFts(current.sql)) return false;
    db.exec("DROP TABLE IF EXISTS chunks_fts;");
    db.exec(schemaSql);
    const insert = db.prepare("INSERT INTO chunks_fts(rowid, content) VALUES (?, ?)");
    const rows = db.prepare("SELECT rowid, content FROM chunks").all() as Array<{ rowid: number | bigint; content: string }>;
    for (const row of rows) insert.run(row.rowid, ftsIndexContent(row.content));
    return true;
  })();
  if (migrated) compactDatabase(db);
  return migrated;
}

function isExternalContentChunkFts(sql: string): boolean {
  const normalized = sql.toLowerCase().replace(/\s+/g, " ");
  return /content\s*=\s*'chunks'/.test(normalized) && /content_rowid\s*=\s*'rowid'/.test(normalized);
}

function migrateChunkVectorSchema(db: SqliteDatabase, schemaSql: string): boolean {
  const columns = tableColumns(db, "chunk_vectors");
  if (!columns.has("vector_json")) {
    return false;
  }

  const migrated = db.transaction(() => {
    if (!tableColumns(db, "chunk_vectors").has("vector_json")) return false;
    migrateLegacyVectorRows(db, schemaSql);
    return true;
  })();
  if (migrated) compactDatabase(db);
  return migrated;
}

function migrateLegacyVectorRows(db: SqliteDatabase, schemaSql: string): void {
  const rows = db.prepare(`
    SELECT chunk_id, provider, model, dimensions, vector_json, created_at
    FROM chunk_vectors
  `).all() as Array<{
    chunk_id: string;
    provider: string;
    model: string;
    dimensions: number;
    vector_json: string;
    created_at: string;
  }>;

  db.exec("DROP INDEX IF EXISTS idx_chunk_vectors_provider;");
  db.exec("ALTER TABLE chunk_vectors RENAME TO chunk_vectors_legacy;");
  db.exec(schemaSql);

  const insert = db.prepare(`
    INSERT INTO chunk_vectors (chunk_id, provider, model, dimensions, vector_blob, created_at)
    VALUES (?, ?, ?, ?, ?, ?)
  `);
  for (const row of rows) {
    insert.run(
      row.chunk_id,
      row.provider,
      row.model,
      row.dimensions,
      encodeVectorJsonAsFloat32Blob(row.vector_json),
      row.created_at
    );
  }

  db.exec("DROP TABLE chunk_vectors_legacy;");
}

function tableColumns(db: SqliteDatabase, tableName: string): Set<string> {
  const rows = db.prepare(`PRAGMA table_info(${tableName})`).all() as Array<{ name: string }>;
  return new Set(rows.map((row) => row.name));
}

function numberValue(value: unknown): number {
  const parsed = Number(value ?? 0);
  return Number.isFinite(parsed) ? parsed : 0;
}

function compactDatabase(db: SqliteDatabase): void {
  db.exec("INSERT INTO chunks_fts(chunks_fts) VALUES('optimize');");
  db.exec("PRAGMA optimize;");
  db.exec("PRAGMA wal_checkpoint(TRUNCATE);");
  db.exec("VACUUM;");
  db.exec("PRAGMA wal_checkpoint(TRUNCATE);");
}
