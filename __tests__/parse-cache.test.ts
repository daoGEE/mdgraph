import { randomBytes } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { indexProject } from "../src/indexer.js";
import * as parser from "../src/parser/markdown-parser.js";
import { ParseCache } from "../src/parser/parse-cache.js";

let root: string;
let file: string;
let snapshot: string;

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

it("reuses a persisted cache across runs while preserving the current file mtime", async () => {
  await indexProject(root);
  const fixedTime = new Date("2020-01-02T00:00:00Z");
  fs.utimesSync(file, fixedTime, fixedTime);
  const expected = parser.parseMarkdownDocument(root, file);

  const parseSpy = vi.spyOn(parser, "parseMarkdownInput");
  const cache = new ParseCache(root, false);
  expect(cache.parse(parser.readMarkdownDocument(root, file))).toEqual(expected);
  expect(expected.updatedAt).toBe(fixedTime.toISOString());
  cache.save();
  expect(parseSpy).not.toHaveBeenCalled();
});

it("invalidates cached entries on content changes even with identical size and mtime", async () => {
  const added = path.join(root, "b.md");
  fs.writeFileSync(added, "# B\n");
  expect(await indexProject(root)).toMatchObject({ changed: 2, skipped: 0 });

  fs.unlinkSync(added);
  const originalMtime = fs.statSync(file).mtime;
  fs.writeFileSync(file, fs.readFileSync(file, "utf8").replace("First", "Other"));
  fs.utimesSync(file, originalMtime, originalMtime);
  expect(await indexProject(root)).toMatchObject({ changed: 1, deleted: 1, skipped: 0 });
});

it("recovers transparently from corrupted cache files and reparses on full indexing", async () => {
  await indexProject(root);
  const parseSpy = vi.spyOn(parser, "parseMarkdownInput");

  fs.writeFileSync(snapshot, "not-valid-gzip-or-json", "utf8");
  expect(await indexProject(root)).toMatchObject({ unchanged: 1, skipped: 0 });
  expect(parseSpy).toHaveBeenCalledTimes(1);

  parseSpy.mockClear();
  expect(await indexProject(root)).toMatchObject({ unchanged: 1, skipped: 0 });
  expect(parseSpy).not.toHaveBeenCalled();

  expect(await indexProject(root, { full: true })).toMatchObject({ changed: 1, skipped: 0 });
  expect(parseSpy).toHaveBeenCalledTimes(1);
});

it("keeps a bounded cache subset when documents exceed the cache byte budget", () => {
  fs.mkdirSync(path.dirname(snapshot), { recursive: true });
  const largeFiles = Array.from({ length: 12 }, (_, index) => ({
    ...parser.readMarkdownDocument(root, file),
    relativePath: `${index}.md`,
    bytes: Buffer.from(`# Large\n\n~~~\n${randomBytes(768 * 1024).toString("base64")}\n~~~\n`)
  }));

  const cache = new ParseCache(root, false);
  for (const input of largeFiles) cache.parse(input);
  cache.save();

  expect(fs.statSync(snapshot).size).toBeLessThanOrEqual(8 * 1024 * 1024);

  const warmCache = new ParseCache(root, false);
  const parseSpy = vi.spyOn(parser, "parseMarkdownInput");
  for (const input of largeFiles.slice(1)) warmCache.parse(input);
  warmCache.save();
  expect(parseSpy.mock.calls.length).toBeLessThan(largeFiles.length - 1);
}, 20_000);

it("leaves a symlink target untouched when saving cache", async () => {
  if (process.platform === "win32") return;
  const target = path.join(root, "unrelated.txt");
  fs.writeFileSync(target, "original");
  fs.mkdirSync(path.dirname(snapshot), { recursive: true });
  fs.symlinkSync(target, snapshot);
  expect(await indexProject(root)).toMatchObject({ changed: 1, skipped: 0 });
  expect(fs.readFileSync(target, "utf8")).toBe("original");
});
