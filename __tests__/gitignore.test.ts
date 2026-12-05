import { execFileSync, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { databasePath, loadConfig } from "../src/config/load-config.js";
import { openExistingDatabase } from "../src/db/connection.js";
import { GraphRepository } from "../src/db/repositories.js";
import { scanMarkdownFiles, scanMarkdownFilesSync } from "../src/scanner/file-scanner.js";
import { watchProject } from "../src/watcher/file-watcher.js";

const roots: string[] = [];

afterEach(() => {
  for (const root of roots.splice(0)) fs.rmSync(root, { recursive: true, force: true });
});

describe("per-directory Git ignore rules", () => {
  it("matches Git for ordered, anchored, escaped, nested, and directory-only rules", async () => {
    const repo = tempRoot();
    git(repo, ["init", "-q"]);
    git(repo, ["config", "core.ignoreCase", "false"]);
    const project = path.join(repo, "workspace");
    write(repo, ".gitignore", [
      "workspace/*.md", "!workspace/README.md", "workspace/docs/cache/*",
      "workspace/docs/no-entry/", "external.md"
    ].join("\n"));
    write(project, ".gitignore", [
      "notes/*.md", "!notes/keep.md", "/root-only.md", "dir-only/", "Upper.md",
      "\\#hash.md", "\\!bang.md", "trimmed.md  ", "trailing\\ /", "docs/**/generated.md"
    ].join("\n"));
    write(project, "docs/.gitignore", [
      "!cache/open/", "/anchored.md  ", "secret.md", "!keep/secret.md",
      "\\#nested.md", "\\!nested.md", "folder-only/ ", "!../blocked.md",
      "/?.md", "wild/[!a].md", "/字面.md"
    ].join("\n"));
    write(project, "docs/no-entry/.gitignore", "!*.md\n");
    write(project, "docs/[rules]/.gitignore", "/hidden.md\n");
    const candidates = [
      "README.md", "blocked.md", "root-only.md", "docs/root-only.md", "docs/ordinary.md",
      "notes/skip.md", "notes/keep.md", "dir-only/hidden.md", "docs/dir-only.md",
      "docs/upper.md", "docs/trimmed.md", "docs/#nested.md", "docs/!nested.md",
      "docs/anchored.md", "docs/deeper/anchored.md", "docs/deeper/generated.md", "docs/generated.md",
      "docs/folder-only/guide.md", "docs/cache/open/keep.md", "docs/cache/closed/hide.md",
      "docs/no-entry/cannot-restore.md", "docs/deeper/secret.md", "docs/keep/secret.md",
      "docs/[rules]/hidden.md", "docs/r/hidden.md", "docs/external.md",
      "docs/b.md", "docs/中.md", "docs/字面.md", "docs/wild/b.md", "docs/wild/中.md",
      ...(process.platform === "win32" ? [] : ["docs/trailing /inside.md"])
    ];
    for (const file of candidates) write(project, file, "# Document\n");
    const expected = candidates.filter((file) => !ignoredByGit(project, file)).sort();
    expect(expected).toContain("docs/cache/open/keep.md");
    expect(expected).not.toContain("docs/no-entry/cannot-restore.md");
    expect(expected).not.toContain("docs/#nested.md");
    expect(expected).not.toContain("docs/!nested.md");
    expect(expected).toContain("docs/中.md");
    expect(expected).toContain("docs/wild/中.md");
    expect(expected).not.toContain("docs/字面.md");
    if (process.platform !== "win32") expect(expected).not.toContain("docs/trailing /inside.md");

    const config = loadConfig(project);
    expect(relativeFiles(project, await scanMarkdownFiles(project, config))).toEqual(expected);
    expect(relativeFiles(project, scanMarkdownFilesSync(project, config))).toEqual(expected);
    git(repo, ["config", "core.ignoreCase", "true"]);
    expect(ignoredByGit(project, "docs/upper.md")).toBe(true);
    expect(relativeFiles(project, await scanMarkdownFiles(project, config))).not.toContain("docs/upper.md");

    write(project, ".mdgraph/config.json", JSON.stringify({ index: { followGitignore: false } }));
    expect(relativeFiles(project, await scanMarkdownFiles(project, loadConfig(project)))).toEqual([...candidates].sort());
  });

  it("retains explicit and built-in excludes for a project without Git", async () => {
    const project = tempRoot();
    write(project, ".gitignore", "*.md\n!keep.md\n!dist/keep.md\n");
    write(project, ".mdgraph/config.json", JSON.stringify({ docs: { exclude: ["docs/excluded/**"] } }));
    for (const file of ["keep.md", "docs/excluded/keep.md", "dist/keep.md", "ignore.md"]) {
      write(project, file, "# Document\n");
    }
    expect(relativeFiles(project, await scanMarkdownFiles(project, loadConfig(project)))).toEqual(["keep.md"]);
  });

  it("inherits rules from a linked Git worktree root", async () => {
    const base = tempRoot();
    const worktree = path.join(base, "linked");
    const repo = path.join(base, "repo");
    fs.mkdirSync(repo);
    git(repo, ["init", "-q"]);
    git(repo, ["-c", "user.name=MDGraph", "-c", "user.email=test@example.test", "commit", "--allow-empty", "-qm", "base"]);
    git(repo, ["worktree", "add", "--quiet", "--detach", worktree, "HEAD"]);
    expect(fs.lstatSync(path.join(worktree, ".git")).isFile()).toBe(true);
    write(worktree, ".gitignore", "/workspace/ignored.md\n");
    write(worktree, "workspace/ignored.md", "# Ignored\n");
    write(worktree, "workspace/kept.md", "# Kept\n");
    const project = path.join(worktree, "workspace");
    expect(relativeFiles(project, await scanMarkdownFiles(project, loadConfig(project)))).toEqual(["kept.md"]);
  });

  it.skipIf(process.platform === "win32")("does not scan or watch external files through local symlinks", async () => {
    const project = tempRoot();
    const external = tempRoot();
    write(project, "keep.md", "# Local\n");
    write(external, "outside.md", "# External\n");
    write(external, ".gitignore", "keep.md\n");
    fs.symlinkSync(external, path.join(project, "external"), "dir");
    fs.symlinkSync(path.join(external, ".gitignore"), path.join(project, ".gitignore"));
    expect(relativeFiles(project, await scanMarkdownFiles(project, loadConfig(project)))).toEqual(["keep.md"]);
    const results: number[] = [];
    const watcher = await watchProject(project, {
      usePolling: true,
      debounceMs: 10,
      onIndexed: (result) => results.push(result.counts.documents)
    });
    try {
      write(external, "new.md", "# Another external document\n");
      write(external, ".gitignore", "*.md\n");
      await new Promise((resolve) => setTimeout(resolve, 400));
      expect(results).toEqual([1]);
      expect(indexedDocuments(project).map(({ path }) => path)).toEqual(["keep.md"]);
      write(project, "keep.md", "# Local update\n");
      await expect.poll(() => indexedDocuments(project).map(({ title }) => title), { timeout: 5000 }).toEqual(["Local update"]);
      expect(results).toEqual([1, 1]);
    } finally {
      await watcher.close();
    }
  });

  it.each([false, true])("reloads nested and ancestor .gitignore controls in watch mode (polling=%s)", async (usePolling) => {
    const repo = tempRoot();
    git(repo, ["init", "-q"]);
    const project = path.join(repo, "workspace");
    write(repo, ".gitignore", "workspace/outside/\n");
    write(project, "outside/late.md", "# Initial\n");
    write(project, "nested/active.md", "# Initial\n");
    const runs: number[] = [];
    const watcher = await watchProject(project, { usePolling, debounceMs: 10, onIndexed: (result) => runs.push(result.counts.documents) });
    try {
      expect(indexedDocuments(project).map(({ path }) => path)).toEqual(["nested/active.md"]);
      write(project, "nested/.gitignore", "*.md\n");
      await expect.poll(() => indexedDocuments(project).length, { timeout: 5000 }).toBe(0);
      write(project, "nested/.gitignore", "*.md\n!active.md\n");
      await expect.poll(() => indexedDocuments(project).map(({ path }) => path), { timeout: 5000 }).toEqual(["nested/active.md"]);
      write(project, "nested/new.md", "# After reopening\n");
      fs.rmSync(path.join(project, "nested/.gitignore"));
      await expect.poll(() => indexedDocuments(project).map(({ path }) => path), { timeout: 5000 }).toEqual(["nested/active.md", "nested/new.md"]);
      write(project, "nested/new.md", "# Modified after replacement\n");
      await expect.poll(() => indexedDocuments(project).map(({ title }) => title), { timeout: 5000 }).toContain("Modified after replacement");

      write(repo, ".gitignore", "workspace/otherxx/\n");
      await expect.poll(() => indexedDocuments(project).map(({ path }) => path), { timeout: 5000 }).toContain("outside/late.md");
      write(repo, ".gitignore", "workspace/outside/\n");
      await expect.poll(() => indexedDocuments(project).map(({ path }) => path), { timeout: 5000 }).not.toContain("outside/late.md");
      fs.rmSync(path.join(repo, ".gitignore"));
      await expect.poll(() => indexedDocuments(project).map(({ path }) => path), { timeout: 5000 }).toContain("outside/late.md");
      write(repo, ".gitignore", "workspace/outside/\n");
      await expect.poll(() => indexedDocuments(project).map(({ path }) => path), { timeout: 5000 }).not.toContain("outside/late.md");
      write(project, ".mdgraph/config.json", JSON.stringify({ index: { followGitignore: false } }));
      await expect.poll(() => indexedDocuments(project).map(({ path }) => path), { timeout: 5000 }).toContain("outside/late.md");
      const previousRuns = runs.length;
      write(repo, ".gitignore", "workspace/outside/\nworkspace/nested/\n");
      write(repo, "sibling/sibling.md", "# Another workspace\n");
      await new Promise((resolve) => setTimeout(resolve, 400));
      expect(runs).toHaveLength(previousRuns);
    } finally {
      await watcher.close();
    }
  }, 20000);
});

function tempRoot(): string {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "mdgraph-gitignore-"));
  roots.push(root);
  return root;
}

function write(root: string, filePath: string, contents: string): void {
  const target = path.join(root, filePath);
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.writeFileSync(target, contents);
}

function git(cwd: string, args: string[]): void {
  execFileSync("git", args, { cwd, windowsHide: true });
}

function ignoredByGit(cwd: string, filePath: string): boolean {
  const result = spawnSync("git", ["-c", `core.excludesFile=${path.join(cwd, "no-global-excludes")}`, "check-ignore", "--no-index", "--quiet", "--", filePath], { cwd, windowsHide: true });
  expect([0, 1]).toContain(result.status);
  return result.status === 0;
}

function relativeFiles(root: string, files: string[]): string[] {
  return files.map((file) => path.relative(root, file).split(path.sep).join("/")).sort();
}

function indexedDocuments(root: string) {
  if (!fs.existsSync(databasePath(root))) return [];
  const repository = new GraphRepository(openExistingDatabase(root));
  try {
    return repository.allDocuments();
  } finally {
    repository.close();
  }
}
