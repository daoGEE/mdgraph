import { spawnSync } from "node:child_process";
import { existsSync, lstatSync, readFileSync, realpathSync } from "node:fs";
import path from "node:path";
import ignore from "ignore";
import { isPathInsideOrEqual } from "../utils/path-safety.js";

export function createGitignoreMatcher(projectRoot: string) {
  const root = path.resolve(projectRoot);
  const realRoot = realpathSync(root);
  const repository = findRepositoryRoot(realRoot);
  const rulesRoot = repository ?? realRoot;
  const ignoreCase = repository !== undefined && gitIgnoresCase(repository);
  const empty = ignore({ ignoreCase });
  const rulesByDirectory = new Map<string, { contents: string; matcher: ReturnType<typeof ignore> }>();
  const ancestorFiles: string[] = [];
  for (let dir = realRoot; dir !== rulesRoot;) {
    dir = path.dirname(dir);
    ancestorFiles.push(path.join(dir, ".gitignore"));
  }

  function rulesAt(directory: string): ReturnType<typeof ignore> {
    const cached = rulesByDirectory.get(directory);
    if (cached) return cached.matcher;
    const parent = directory === rulesRoot ? empty : rulesAt(path.dirname(directory));
    const contents = readGitignore(directory);
    const scope = gitPath(rulesRoot, directory);
    // One ordered matcher sees all ancestor rules before applying Git's
    // excluded-parent rule. A nearer file can reopen a directory first.
    const matcher = contents
      ? ignore({ ignoreCase }).add(parent).add(
        scope ? scopeRules(contents, scope).map(utf8Bytes) : utf8Bytes(contents.replace(/^\uFEFF/, ""))
      )
      : parent;
    rulesByDirectory.set(directory, { contents, matcher });
    return matcher;
  }

  if (ancestorFiles.length) rulesAt(path.dirname(realRoot));

  return {
    ancestorFiles,
    ignores(candidatePath: string, directory = false): boolean {
      if (!isPathInsideOrEqual(root, candidatePath)) return false;
      const actual = path.resolve(realRoot, path.relative(root, candidatePath));
      const relative = gitPath(rulesRoot, actual);
      if (!relative) return false;
      const rules = rulesAt(path.dirname(actual));
      return rules !== empty && rules.ignores(utf8Bytes(directory ? `${relative}/` : relative));
    },
    rulesChanged(): boolean {
      for (const [directory, rule] of rulesByDirectory) {
        if (rule.contents !== readGitignore(directory)) return true;
      }
      return false;
    }
  };
}

function findRepositoryRoot(root: string): string | undefined {
  for (let dir = root;; dir = path.dirname(dir)) {
    if (existsSync(path.join(dir, ".git"))) return dir;
    if (dir === path.dirname(dir)) return undefined;
  }
}

function gitIgnoresCase(repository: string): boolean {
  const result = spawnSync("git", ["config", "--type=bool", "--get", "core.ignoreCase"], {
    cwd: repository, encoding: "utf8", timeout: 1000, windowsHide: true
  });
  return result.status === 0 && result.stdout.trim() === "true";
}

function gitPath(root: string, target: string): string {
  return path.relative(root, target).split(path.sep).join("/");
}

function utf8Bytes(value: string): string {
  // Git wildmatch counts UTF-8 bytes for '?' and bracket expressions.
  return /^[\x00-\x7F]*$/.test(value) ? value : Buffer.from(value, "utf8").toString("latin1");
}

function readGitignore(directory: string): string {
  const filename = path.join(directory, ".gitignore");
  try {
    // Git does not read symbolic links as per-directory rules.
    return lstatSync(filename).isFile() ? readFileSync(filename, "utf8") : "";
  } catch {
    return "";
  }
}

function scopeRules(contents: string, scope: string): string[] {
  const prefix = `/${scope.replace(/[\\*?\[\]]/g, "\\$&")}/`;
  const result: string[] = [];
  for (const line of contents.replace(/^\uFEFF/, "").split(/\r?\n/)) {
    if (line.startsWith("#")) continue;
    const negated = line.startsWith("!");
    const pattern = negated ? line.slice(1) : line;
    const pathname = pattern.replace(/ +$/, "");
    if (!pathname || pathname === "/") continue;
    const scoped = pathname.startsWith("/") || pathname.replace(/\/$/, "").includes("/")
      ? prefix + pattern.replace(/^\//, "")
      : `${prefix}**/${pattern}`;
    result.push(negated ? `!${scoped}` : scoped);
  }
  return result;
}
