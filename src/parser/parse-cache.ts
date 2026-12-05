import { createHash, randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { deserialize, serialize } from "node:v8";
import { gunzipSync, gzipSync } from "node:zlib";
import { PARSER_LIMITS } from "../config/limits.js";
import type { ParsedDocument } from "../types.js";
import { packageVersion } from "../version.js";
import { parseMarkdownInput, type readMarkdownDocument } from "./markdown-parser.js";

const maxCompressedBytes = 8 * 1024 * 1024;
const maxDecodedBytes = 32 * 1024 * 1024;
const snapshotFormat = "mdgraph-parse-cache/1";
const snapshotHeader = Buffer.from(`${snapshotFormat}\n`);
const readFlags = fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW ?? 0) | (fs.constants.O_NONBLOCK ?? 0);
// Bump when changing how the parser interprets a document within a package version.
const parserRevision = 2;

type CachedDocument = Omit<ParsedDocument, "absolutePath" | "relativePath" | "updatedAt" | "body">;

interface CacheEntry {
  sourceHash: string;
  decodedBytes: number;
  compressed: Buffer;
}

interface CachedPayload {
  bodyOffset: number;
  document: CachedDocument;
}

interface Snapshot {
  version: string;
  entries: Map<string, CacheEntry>;
}

export class ParseCache {
  private readonly target: string;
  private readonly version: string;
  private readonly previous: Map<string, CacheEntry>;
  private readonly current = new Map<string, CacheEntry>();
  private compressedBytes = 0;
  private decodedBytes = 0;
  private changed = false;
  private budgetReached = false;

  constructor(projectRoot: string, private readonly forceParse: boolean) {
    this.target = path.resolve(projectRoot, ".mdgraph", "parse-cache");
    this.version = JSON.stringify([packageVersion(), parserRevision, PARSER_LIMITS]);
    this.previous = forceParse ? new Map() : this.load();
  }

  parse(input: ReturnType<typeof readMarkdownDocument>): ParsedDocument {
    const key = input.relativePath;
    const sourceHash = createHash("sha256").update(input.bytes).digest("hex");
    const cached = this.previous.get(key);
    if (cached?.sourceHash === sourceHash) {
      const parsed = this.decode(input, cached);
      if (parsed) {
        this.keep(key, cached);
        return parsed;
      }
    }
    const parsed = parseMarkdownInput(input);
    if (!this.budgetReached) {
      this.encode(key, sourceHash, input, parsed);
    }
    this.changed ||= this.current.has(key);
    return parsed;
  }

  save(): void {
    if (!this.changed && this.previous.size === this.current.size
      && !(this.forceParse && this.current.size === 0 && this.load(true).size > 0)) return;
    let temporary: string | undefined;
    try {
      if (!this.isCacheDirectory()) return;
      const existing = fs.lstatSync(this.target, { throwIfNoEntry: false });
      if (existing && !this.ownsFile(existing)) return;
      const snapshot = serialize({ version: this.version, entries: this.current } satisfies Snapshot);
      if (snapshotHeader.byteLength + snapshot.byteLength > maxCompressedBytes) return;
      const candidate = `${this.target}.${randomUUID()}.tmp`;
      const fd = fs.openSync(candidate, "wx", 0o600);
      temporary = candidate;
      try {
        fs.writeFileSync(fd, snapshotHeader);
        fs.writeFileSync(fd, snapshot);
      } finally {
        fs.closeSync(fd);
      }
      if (!this.isCacheDirectory()) return;
      if (existing) {
        if (!this.ownsFile(existing)) return;
        fs.renameSync(temporary, this.target);
        temporary = undefined;
      } else {
        fs.linkSync(temporary, this.target);
      }
    } catch {
      // The graph can still be indexed whenever the auxiliary cache is unavailable.
    } finally {
      if (temporary) {
        try { fs.unlinkSync(temporary); } catch { /* Best-effort cleanup of our own file. */ }
      }
    }
  }

  private load(acceptOldVersion = false): Map<string, CacheEntry> {
    try {
      if (!this.isCacheDirectory()) return new Map();
      const file = fs.lstatSync(this.target);
      if (!file.isFile() || file.size > maxCompressedBytes) return new Map();
      const fd = fs.openSync(this.target, readFlags);
      try {
        const opened = fs.fstatSync(fd);
        if (!isOwnedSnapshot(fd, file, opened) || opened.size > maxCompressedBytes) {
          return new Map();
        }
        const payload = Buffer.alloc(opened.size - snapshotHeader.byteLength);
        if (fs.readSync(fd, payload, 0, payload.length, snapshotHeader.byteLength) !== payload.length) return new Map();
        const snapshot = deserialize(payload) as Snapshot;
        if (typeof snapshot.version === "string" && (acceptOldVersion || snapshot.version === this.version)
          && snapshot.entries instanceof Map) return snapshot.entries;
      } finally {
        fs.closeSync(fd);
      }
    } catch {
      // A missing, unreadable or corrupted snapshot is a cache miss.
    }
    return new Map();
  }

  private isCacheDirectory(): boolean {
    return fs.lstatSync(path.dirname(this.target), { throwIfNoEntry: false })?.isDirectory() ?? false;
  }

  private ownsFile(existing: fs.Stats): boolean {
    if (!existing.isFile()) return false;
    const fd = fs.openSync(this.target, readFlags);
    try {
      return isOwnedSnapshot(fd, existing, fs.fstatSync(fd));
    } finally {
      fs.closeSync(fd);
    }
  }

  private encode(key: string, sourceHash: string, input: ReturnType<typeof readMarkdownDocument>, parsed: ParsedDocument): void {
    try {
      const { absolutePath, relativePath, updatedAt, body, ...document } = parsed;
      const bodyOffset = input.bytes.toString("utf8").length - body.length;
      const payload = serialize({ bodyOffset, document } satisfies CachedPayload);
      if (payload.byteLength > maxDecodedBytes - this.decodedBytes) {
        this.budgetReached ||= this.current.size > 0;
        return;
      }
      this.keep(key, { sourceHash, decodedBytes: payload.byteLength, compressed: gzipSync(payload, { level: 1 }) });
    } catch {
      // Some front matter may not have a serializable representation.
    }
  }

  private decode(input: ReturnType<typeof readMarkdownDocument>, entry: CacheEntry): ParsedDocument | undefined {
    try {
      if (!Number.isInteger(entry.decodedBytes) || entry.decodedBytes <= 0 || entry.decodedBytes > maxDecodedBytes) return;
      const payload = gunzipSync(entry.compressed, { maxOutputLength: entry.decodedBytes });
      if (payload.byteLength !== entry.decodedBytes) return;
      const { bodyOffset, document } = deserialize(payload) as CachedPayload;
      const raw = input.bytes.toString("utf8");
      if (!Number.isInteger(bodyOffset) || bodyOffset < 0 || bodyOffset > raw.length || !isCachedDocument(document)) return;
      return { ...document, absolutePath: input.absolutePath, relativePath: input.relativePath, updatedAt: input.updatedAt, body: raw.slice(bodyOffset) };
    } catch {
      return undefined;
    }
  }

  private keep(key: string, entry: CacheEntry): void {
    // Account for the entry fields, map framing and the path as well as the payload.
    const storedBytes = entry.compressed.byteLength + key.length * 2 + 256;
    if (this.compressedBytes + storedBytes > maxCompressedBytes - 1024
      || this.decodedBytes + entry.decodedBytes > maxDecodedBytes) {
      this.budgetReached ||= this.current.size > 0;
      return;
    }
    this.compressedBytes += storedBytes;
    this.decodedBytes += entry.decodedBytes;
    this.current.set(key, entry);
  }
}

function isOwnedSnapshot(fd: number, expected: fs.Stats, opened: fs.Stats): boolean {
  if (!opened.isFile() || opened.dev !== expected.dev || opened.ino !== expected.ino) return false;
  const header = Buffer.alloc(snapshotHeader.byteLength);
  return fs.readSync(fd, header, 0, header.length, 0) === header.length && header.equals(snapshotHeader);
}

function hasFields(value: unknown, strings: readonly string[], integers: readonly string[], optionalStrings: readonly string[] = []): boolean {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return false;
  const record = value as Record<string, unknown>;
  return strings.every((key) => typeof record[key] === "string")
    && integers.every((key) => Number.isSafeInteger(record[key]))
    && optionalStrings.every((key) => record[key] == null || typeof record[key] === "string");
}

function isCachedDocument(document: CachedDocument): boolean {
  if (!hasFields(document, ["id", "title", "hash"], [])) return false;
  const frontmatter = document.frontmatter;
  if (!hasFields(frontmatter, [], [], ["id", "title", "type", "status", "trust_tier"])) return false;
  for (const key of ["tags", "defines", "depends_on", "implements", "supersedes", "deprecated_by", "source_refs"]) {
    const field = frontmatter[key];
    if (field !== undefined && !isList(field, (value) => typeof value === "string")) return false;
  }
  return isList(document.sections, (item) => hasFields(item, ["id", "anchor", "heading", "content"], ["level", "startLine", "endLine"]))
    && document.sections.length > 0
    && isList(document.frontmatterDiagnostics, (item) => hasFields(item, ["code", "message"], ["line"], ["field", "expected", "actual"]))
    && isList(document.markdownLinks, (item) => hasFields(item, ["text", "url"], ["line"], ["title", "sectionId"]))
    && isList(document.wikiLinks, (item) => hasFields(item, ["raw", "target"], ["line"], ["anchor", "alias", "sectionId"]))
    && isList(document.codeBlocks, (item) => hasFields(item, ["value"], ["line"], ["language", "sectionId"]))
    && isList(document.inlineCode, (item) => hasFields(item, ["value"], ["line"], ["language", "sectionId"]));
}

function isList(value: unknown, validItem: (item: unknown) => boolean): boolean {
  if (!Array.isArray(value)) return false;
  for (const item of value) {
    if (!validItem(item)) return false;
  }
  return true;
}
