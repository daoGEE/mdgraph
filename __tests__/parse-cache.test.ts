import { execFileSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { deserialize, serialize } from "node:v8";
import { gunzipSync, gzipSync } from "node:zlib";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { indexProject } from "../src/indexer.js";
import * as parser from "../src/parser/markdown-parser.js";
import { ParseCache } from "../src/parser/parse-cache.js";

vi.mock("node:zlib", async (importOriginal) => {
  const zlib = await importOriginal<typeof import("node:zlib")>();
  return { ...zlib, gzipSync: vi.fn(zlib.gzipSync) };
});

let root: string;
let file: string;
let snapshot: string;
const snapshotHeader = Buffer.from("mdgraph-parse-cache/1\n");

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), "mdgraph-parse-cache-"));
  file = path.join(root, "a.md");
  snapshot = path.join(root, ".mdgraph", "parse-cache");
  fs.writeFileSync(file, "\uFEFF---\r\ntitle: First\r\ntags: [one]\r\n---\r\n# A\r\n\r\n`snippet` [[b]] [untitled](b.md)\r\n\r\n```\r\nno language\r\n```\r\n");
});

afterEach(() => {
  vi.restoreAllMocks();
  fs.rmSync(root, { recursive: true, force: true });
});

function readSnapshot() {
  return deserialize(fs.readFileSync(snapshot).subarray(snapshotHeader.byteLength)) as {
    version: string;
    entries: Map<string, { sourceHash: string; decodedBytes: number; compressed: Buffer }>;
  };
}

function writeSnapshot(value: ReturnType<typeof readSnapshot>): void {
  fs.writeFileSync(snapshot, Buffer.concat([snapshotHeader, serialize(value)]));
}

it("reuses a snapshot created by a separate CLI process and uses the current mtime", () => {
  const cli = fileURLToPath(new URL("../dist/bin/mdgraph.js", import.meta.url));
  execFileSync(process.execPath, [cli, "index", "--json"], { cwd: root });
  const saved = fs.readFileSync(snapshot);
  const fixedTime = new Date("2020-01-02T00:00:00Z");
  fs.utimesSync(file, fixedTime, fixedTime);
  const expected = parser.parseMarkdownDocument(root, file);
  const parse = vi.spyOn(parser, "parseMarkdownInput");
  const cache = new ParseCache(root, false);
  expect(cache.parse(parser.readMarkdownDocument(root, file))).toEqual(expected);
  expect(expected.updatedAt).toEqual(fixedTime.toISOString());
  cache.save();
  expect(parse).not.toHaveBeenCalled();
  expect(fs.readFileSync(snapshot)).toEqual(saved);
});

it("rereads exact content even with identical size and mtime and prunes deleted entries", async () => {
  const added = path.join(root, "b.md");
  fs.writeFileSync(added, "# B");
  expect(await indexProject(root)).toMatchObject({ changed: 2, skipped: 0 });
  fs.unlinkSync(added);
  const originalMtime = fs.statSync(file).mtime;
  fs.writeFileSync(file, fs.readFileSync(file, "utf8").replace("First", "Other"));
  fs.utimesSync(file, originalMtime, originalMtime);
  expect(await indexProject(root)).toMatchObject({ changed: 1, deleted: 1, skipped: 0 });
  expect([...readSnapshot().entries.keys()]).toEqual(["a.md"]);
});

it("reparses and repairs incompatible or corrupted data, and reparses on full indexing", async () => {
  await indexProject(root);
  const current = readSnapshot();
  const parse = vi.spyOn(parser, "parseMarkdownInput");
  writeSnapshot({ ...current, version: "old" });
  expect(await indexProject(root)).toMatchObject({ unchanged: 1, skipped: 0 });
  expect(readSnapshot().version).toBe(current.version);
  fs.writeFileSync(snapshot, Buffer.concat([snapshotHeader, Buffer.from("corrupt")]));
  expect(await indexProject(root)).toMatchObject({ unchanged: 1, skipped: 0 });
  expect(readSnapshot().version).toBe(current.version);
  expect(await indexProject(root, { full: true })).toMatchObject({ changed: 1, skipped: 0 });
  expect(parse).toHaveBeenCalledTimes(3);
});

it("keeps a reusable subset and prunes deleted entries after exceeding the byte budget", () => {
  fs.mkdirSync(path.dirname(snapshot));
  const largeFiles = Array.from({ length: 12 }, (_, index) => ({
    ...parser.readMarkdownDocument(root, file),
    relativePath: `${index}.md`,
    bytes: Buffer.from(`# Large\n\n~~~\n${randomBytes(768 * 1024).toString("base64")}\n~~~\n`)
  }));
  const cache = new ParseCache(root, false);
  vi.mocked(gzipSync).mockClear();
  for (const input of [...largeFiles, parser.readMarkdownDocument(root, file)]) cache.parse(input);
  cache.save();

  const first = readSnapshot();
  expect(first.entries.size).toBeGreaterThan(0);
  expect(first.entries.size).toBeLessThan(largeFiles.length);
  expect(gzipSync).toHaveBeenCalledTimes(first.entries.size + 1);
  expect(fs.statSync(snapshot).size).toBeLessThanOrEqual(8 * 1024 * 1024);

  const warmCache = new ParseCache(root, false);
  const parse = vi.spyOn(parser, "parseMarkdownInput");
  for (const input of largeFiles.slice(1)) warmCache.parse(input);
  warmCache.save();
  expect(parse.mock.calls.length).toBeLessThan(largeFiles.length - 1);
  expect(readSnapshot().entries.has("0.md")).toBe(false);
}, 20_000);

it("reparses a structurally invalid cached payload", async () => {
  await indexProject(root);
  const saved = readSnapshot();
  const entry = saved.entries.get("a.md")!;
  const data = deserialize(gunzipSync(entry.compressed));
  data.document.wikiLinks = [{ line: 1, target: null }];
  const payload = serialize(data);
  saved.entries.set("a.md", { ...entry, compressed: gzipSync(payload), decodedBytes: payload.byteLength });
  writeSnapshot(saved);
  const parse = vi.spyOn(parser, "parseMarkdownInput");
  expect(await indexProject(root)).toMatchObject({ unchanged: 1, skipped: 0 });
  expect(parse).toHaveBeenCalledOnce();
});

it("clears the old cache entries on a full index of an empty project", async () => {
  await indexProject(root);
  const owned = readSnapshot();
  expect(owned.entries.size).toBe(1);
  writeSnapshot({ ...owned, version: "previous parser version" });
  fs.unlinkSync(file);
  expect(await indexProject(root, { full: true })).toMatchObject({ files: 0, skipped: 0, mode: "full" });
  expect(readSnapshot().entries.size).toBe(0);
});

it.each(["user data", "mdgraph-parse-cache/2\nunknown payload"])(
  "preserves an existing unrecognized regular file during incremental and full indexing",
  async (content) => {
    await indexProject(root);
    fs.writeFileSync(snapshot, content);
    fs.appendFileSync(file, "\nchanged");
    expect(await indexProject(root)).toMatchObject({ changed: 1, skipped: 0, mode: "incremental" });
    expect(fs.readFileSync(snapshot, "utf8")).toBe(content);
    expect(await indexProject(root, { full: true })).toMatchObject({ changed: 1, skipped: 0, mode: "full" });
    expect(fs.readFileSync(snapshot, "utf8")).toBe(content);
  }
);

it("leaves a cache symlink and its external target untouched", async () => {
  if (process.platform === "win32") return;
  const target = path.join(root, "unrelated.txt");
  fs.writeFileSync(target, "original");
  fs.mkdirSync(path.dirname(snapshot));
  fs.symlinkSync(target, snapshot);
  expect(await indexProject(root)).toMatchObject({ changed: 1, skipped: 0 });
  expect(fs.readlinkSync(snapshot)).toBe(target);
  expect(fs.readFileSync(target, "utf8")).toBe("original");
});
