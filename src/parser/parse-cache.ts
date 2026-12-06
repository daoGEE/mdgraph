import { createHash, randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { gunzipSync, gzipSync } from "node:zlib";
import type { ParsedDocument } from "../types.js";
import { packageVersion } from "../version.js";
import { parseMarkdownInput, type readMarkdownDocument } from "./markdown-parser.js";

const maxCompressedBytes = 8 * 1024 * 1024;
const maxDecodedBytes = 32 * 1024 * 1024;
// Bump when changing how the parser interprets a document within a package version.
const parserRevision = 3;

type CachedDocument = Omit<ParsedDocument, "absolutePath" | "relativePath" | "updatedAt" | "body">;

interface CacheEntry {
  sourceHash: string;
  bodyOffset: number;
  document: CachedDocument;
}

interface Snapshot {
  format: "mdgraph-parse-cache/json-1";
  version: string;
  entries: Record<string, CacheEntry>;
}

export class ParseCache {
  private readonly target: string;
  private readonly version: string;
  private readonly previous: Map<string, CacheEntry>;
  private readonly current = new Map<string, CacheEntry>();
  private decodedBytes = 0;
  private changed = false;
  private budgetReached = false;

  constructor(projectRoot: string, private readonly forceParse: boolean) {
    this.target = path.resolve(projectRoot, ".mdgraph", "parse-cache");
    this.version = JSON.stringify([packageVersion(), parserRevision]);
    this.previous = forceParse ? new Map() : this.load();
  }

  parse(input: ReturnType<typeof readMarkdownDocument>): ParsedDocument {
    const key = input.relativePath;
    const sourceHash = createHash("sha256").update(input.bytes).digest("hex");
    const cached = this.previous.get(key);
    if (cached?.sourceHash === sourceHash) {
      const parsed = this.restore(input, cached);
      if (parsed) {
        this.keep(key, cached);
        return parsed;
      }
    }
    const parsed = parseMarkdownInput(input);
    if (!this.budgetReached) {
      this.store(key, sourceHash, input, parsed);
    }
    this.changed ||= this.current.has(key);
    return parsed;
  }

  save(): void {
    if (!this.changed && this.previous.size === this.current.size && !this.forceParse) {
      return;
    }
    let temporary: string | undefined;
    try {
      const cacheDir = path.dirname(this.target);
      if (!fs.existsSync(cacheDir) || !fs.statSync(cacheDir).isDirectory()) {
        return;
      }
      const existing = fs.lstatSync(this.target, { throwIfNoEntry: false });
      if (existing && !existing.isFile()) {
        return;
      }
      const entries = [...this.current.entries()];
      let compressed = this.compressSnapshot(entries);
      while (compressed.byteLength > maxCompressedBytes && entries.length > 0) {
        entries.length = Math.floor(entries.length * (maxCompressedBytes / compressed.byteLength) * 0.9);
        compressed = this.compressSnapshot(entries);
      }
      if (compressed.byteLength > maxCompressedBytes) {
        return;
      }
      temporary = `${this.target}.${randomUUID()}.tmp`;
      fs.writeFileSync(temporary, compressed, { mode: 0o600 });
      fs.renameSync(temporary, this.target);
      temporary = undefined;
    } catch {
      // Auxiliary cache errors must never block indexing.
    } finally {
      if (temporary) {
        try { fs.unlinkSync(temporary); } catch { /* ignore cleanup error */ }
      }
    }
  }

  private compressSnapshot(entries: Array<[string, CacheEntry]>): Buffer {
    const snapshot: Snapshot = {
      format: "mdgraph-parse-cache/json-1",
      version: this.version,
      entries: Object.fromEntries(entries)
    };
    return gzipSync(Buffer.from(JSON.stringify(snapshot), "utf8"), { level: 1 });
  }

  private load(): Map<string, CacheEntry> {
    try {
      const stat = fs.lstatSync(this.target);
      if (!stat.isFile() || stat.size > maxCompressedBytes) {
        return new Map();
      }
      const raw = gunzipSync(fs.readFileSync(this.target), { maxOutputLength: maxDecodedBytes }).toString("utf8");
      const snapshot = JSON.parse(raw) as Partial<Snapshot>;
      if (
        snapshot.format !== "mdgraph-parse-cache/json-1"
        || snapshot.version !== this.version
        || !snapshot.entries
        || typeof snapshot.entries !== "object"
        || Array.isArray(snapshot.entries)
      ) {
        return new Map();
      }
      return new Map(Object.entries(snapshot.entries));
    } catch {
      // Missing, unreadable, or corrupt cache is treated as a normal cache miss.
      return new Map();
    }
  }

  private store(key: string, sourceHash: string, input: ReturnType<typeof readMarkdownDocument>, parsed: ParsedDocument): void {
    try {
      const { absolutePath, relativePath, updatedAt, body, ...document } = parsed;
      const bodyOffset = input.bytes.toString("utf8").length - body.length;
      const entry: CacheEntry = { sourceHash, bodyOffset, document };
      const estimatedBytes = Buffer.byteLength(JSON.stringify(entry), "utf8") + key.length + 64;
      if (this.decodedBytes + estimatedBytes > maxDecodedBytes) {
        this.budgetReached ||= this.current.size > 0;
        return;
      }
      this.decodedBytes += estimatedBytes;
      this.current.set(key, entry);
    } catch {
      // Skip non-serializable front matter values without failing indexing.
    }
  }

  private restore(input: ReturnType<typeof readMarkdownDocument>, entry: CacheEntry): ParsedDocument | undefined {
    const raw = input.bytes.toString("utf8");
    if (
      !Number.isInteger(entry.bodyOffset)
      || entry.bodyOffset < 0
      || entry.bodyOffset > raw.length
      || !entry.document
      || typeof entry.document.id !== "string"
      || !Array.isArray(entry.document.sections)
      || entry.document.sections.length === 0
    ) {
      return undefined;
    }
    return {
      ...entry.document,
      absolutePath: input.absolutePath,
      relativePath: input.relativePath,
      updatedAt: input.updatedAt,
      body: raw.slice(entry.bodyOffset)
    };
  }

  private keep(key: string, entry: CacheEntry): void {
    const estimatedBytes = Buffer.byteLength(JSON.stringify(entry), "utf8") + key.length + 64;
    if (this.decodedBytes + estimatedBytes > maxDecodedBytes) {
      this.budgetReached ||= this.current.size > 0;
      return;
    }
    this.decodedBytes += estimatedBytes;
    this.current.set(key, entry);
  }
}
