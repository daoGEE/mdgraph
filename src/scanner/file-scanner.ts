import fs from "node:fs/promises";
import { readdir, readdirSync, statSync } from "node:fs";
import path from "node:path";
import { glob, globSync } from "tinyglobby";
import type { MDGraphConfig } from "../types.js";
import { BUILT_IN_DOC_EXCLUDES } from "../config/load-config.js";
import { isPathInsideOrEqual } from "../utils/path-safety.js";
import { createGitignoreMatcher } from "./gitignore.js";

export async function scanMarkdownFiles(projectRoot: string, config: MDGraphConfig): Promise<string[]> {
  const ignore = documentExcludePatterns(config);
  const gitignore = config.index.followGitignore ? createGitignoreMatcher(projectRoot) : undefined;
  let entries: string[];
  try {
    entries = await glob(config.docs.include, {
      cwd: projectRoot,
      absolute: true,
      onlyFiles: true,
      expandDirectories: false,
      dot: false,
      followSymbolicLinks: false,
      ignore,
      fs: gitignore && gitignoreScanFs(gitignore)
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    throw new Error(`Failed to scan Markdown files from ${projectRoot}: ${message}. Check docs.include and docs.exclude globs in ${path.join(projectRoot, ".mdgraph", "config.json")}.`);
  }

  const allowedExtensions = config.index.parseMdx ? [".md", ".mdx"] : [".md"];
  const accepted: string[] = [];

  for (const entry of [...new Set(entries)].sort()) {
    if (!isPathInsideOrEqual(projectRoot, entry)) {
      continue;
    }
    if (!allowedExtensions.some((extension) => entry.toLowerCase().endsWith(extension))) {
      continue;
    }
    if (gitignore?.ignores(entry)) continue;
    const stat = await safeStat(entry);
    if (stat && stat.size <= config.index.maxFileBytes) {
      accepted.push(entry);
    }
  }

  return accepted;
}

export function scanMarkdownFilesSync(projectRoot: string, config: MDGraphConfig): string[] {
  const ignore = documentExcludePatterns(config);
  const gitignore = config.index.followGitignore ? createGitignoreMatcher(projectRoot) : undefined;
  let entries: string[];
  try {
    entries = globSync(config.docs.include, {
      cwd: projectRoot,
      absolute: true,
      onlyFiles: true,
      expandDirectories: false,
      dot: false,
      followSymbolicLinks: false,
      ignore,
      fs: gitignore && gitignoreScanFs(gitignore)
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    throw new Error(`Failed to scan Markdown files from ${projectRoot}: ${message}. Check docs.include and docs.exclude globs in ${path.join(projectRoot, ".mdgraph", "config.json")}.`);
  }

  const allowedExtensions = config.index.parseMdx ? [".md", ".mdx"] : [".md"];
  return [...new Set(entries)].sort().filter((entry) => {
    if (!isPathInsideOrEqual(projectRoot, entry)) {
      return false;
    }
    if (!allowedExtensions.some((extension) => entry.toLowerCase().endsWith(extension))) {
      return false;
    }
    if (gitignore?.ignores(entry)) return false;
    const stat = safeStatSync(entry);
    return Boolean(stat && stat.size <= config.index.maxFileBytes);
  });
}

export function documentExcludePatterns(config: MDGraphConfig): string[] {
  return [...new Set([...BUILT_IN_DOC_EXCLUDES, ...config.docs.exclude])];
}

function gitignoreScanFs(gitignore: ReturnType<typeof createGitignoreMatcher>) {
  // tinyglobby's directory reader handles explicit globs independently. Return
  // no entries for Git-excluded directories so traversal stops at that boundary.
  return {
    readdir: ((...args: Parameters<typeof readdir>) => {
      if (typeof args[0] === "string" && gitignore.ignores(args[0], true)) {
        queueMicrotask(() => args[2](null, []));
      } else {
        readdir(...args);
      }
    }) as typeof readdir,
    readdirSync: ((...args: Parameters<typeof readdirSync>) => (
      typeof args[0] === "string" && gitignore.ignores(args[0], true) ? [] : readdirSync(...args)
    )) as typeof readdirSync
  };
}

async function safeStat(filePath: string): Promise<Awaited<ReturnType<typeof fs.stat>> | undefined> {
  try {
    return await fs.stat(filePath);
  } catch {
    return undefined;
  }
}

function safeStatSync(filePath: string): ReturnType<typeof statSync> | undefined {
  try {
    return statSync(filePath);
  } catch {
    return undefined;
  }
}
