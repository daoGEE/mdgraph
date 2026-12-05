import chokidar, { type FSWatcher } from "chokidar";
import { mkdirSync, readFileSync, realpathSync, statSync, unwatchFile, watchFile, type Stats } from "node:fs";
import path from "node:path";
import { loadConfig } from "../config/load-config.js";
import { openExistingDatabase } from "../db/connection.js";
import { GraphRepository } from "../db/repositories.js";
import { contentHash } from "../utils/id.js";
import { relativeUnixPath } from "../utils/text.js";
import { indexProject, type IndexResult } from "../indexer.js";
import { documentExcludePatterns } from "../scanner/file-scanner.js";
import { createGitignoreMatcher } from "../scanner/gitignore.js";
import { isPathInsideOrEqual } from "../utils/path-safety.js";
import { WatchHealthTracker, type WatchHealthSnapshot } from "./watch-health.js";

export interface WatchProjectOptions {
  debounceMs?: number;
  semantic?: boolean;
  usePolling?: boolean;
  onIndexed?: (result: IndexResult) => void;
  onError?: (error: Error) => void;
  onHealthChanged?: (health: WatchHealthSnapshot) => void;
}

export interface WatchHandle {
  close: () => Promise<void>;
  getHealth: () => WatchHealthSnapshot;
}

export async function watchProject(projectRoot: string, options: WatchProjectOptions = {}): Promise<WatchHandle> {
  const health = new WatchHealthTracker(options.usePolling ?? false, options.onHealthChanged);
  let config: ReturnType<typeof loadConfig>;
  try {
    config = loadConfig(projectRoot);
    // Register the config directory before indexing creates and writes its DB.
    mkdirSync(path.join(projectRoot, ".mdgraph"), { recursive: true });
  } catch (error) {
    health.recordError(error, "startup");
    notifyError(options.onError, error);
    health.close();
    throw error;
  }
  const debounceMs = options.debounceMs ?? 250;
  let timer: NodeJS.Timeout | undefined;
  let running = false;
  let queued = false;
  let closed = false;
  let ready = false;
  let activeIndex: Promise<void> | undefined;
  let reloadInFlight: Promise<void> | undefined;
  let reloadQueued = false;
  let indexedDocuments = new Map<string, { id: string; hash: string }>();
  const watchedAncestorFiles = new Set<string>();

  const runIndex = async (): Promise<void> => {
    if (closed) {
      return;
    }
    if (running) {
      queued = true;
      await activeIndex;
      return;
    }
    running = true;
    activeIndex = (async () => {
      try {
        const result = await indexProject(projectRoot, { semantic: options.semantic });
        try {
          const db = openExistingDatabase(projectRoot);
          try {
            indexedDocuments = new GraphRepository(db).documentHashes();
            for (const file of result.skippedFiles) indexedDocuments.delete(file.path);
          } finally {
            db.close();
          }
        } catch {
          // Keep events eligible for indexing when the hash snapshot is unavailable.
          indexedDocuments.clear();
        }
        health.recordIndexSuccess();
        notifyIndexed(options.onIndexed, result);
      } catch (error) {
        health.recordError(error, "indexing");
        notifyError(options.onError, error);
      } finally {
        running = false;
        activeIndex = undefined;
        if (!closed && queued) {
          queued = false;
          scheduleIndex();
        }
      }
    })();
    await activeIndex;
  };

  const scheduleIndex = (): void => {
    if (closed) {
      return;
    }
    if (timer) {
      clearTimeout(timer);
    }
    timer = setTimeout(() => {
      timer = undefined;
      void runIndex();
    }, debounceMs);
  };

  const scheduleIndexForMarkdown = (filePath: string, event: string): void => {
    const lower = filePath.toLowerCase();
    if (lower.endsWith(".md") || (config.index.parseMdx && lower.endsWith(".mdx"))) {
      const absolutePath = path.resolve(projectRoot, filePath);
      if (!isPathInsideOrEqual(projectRoot, absolutePath)) return;
      const indexed = indexedDocuments.get(relativeUnixPath(projectRoot, absolutePath));
      if (event === "change" && indexed) {
        try {
          // Native watch can report a file read as a change; indexed content decides.
          if (statSync(absolutePath).size <= config.index.maxFileBytes
            && contentHash(readFileSync(absolutePath, "utf8")) === indexed.hash) return;
        } catch {
          // Let indexing diagnose unreadable or concurrently removed documents.
        }
      }
      scheduleIndex();
    }
  };

  const bindWatcher = (candidate: FSWatcher, isControlFile: (filePath: string) => boolean): void => {
    const onFileEvent = async (event: string, filePath: string): Promise<void> => {
      if (isControlFile(filePath)) {
        void reloadWatchRules();
        return;
      }
      if (activeIndex) await activeIndex;
      if (!closed) scheduleIndexForMarkdown(filePath, event);
    };
    candidate.on("add", (filePath) => onFileEvent("add", filePath));
    candidate.on("change", (filePath) => onFileEvent("change", filePath));
    candidate.on("unlink", (filePath) => onFileEvent("unlink", filePath));
    candidate.on("error", (error) => {
      if (!ready) return;
      health.recordError(error, "runtime");
      notifyError(options.onError, error);
    });
  };

  const createWatcher = (nextConfig: typeof config) => {
    const root = realpathSync(projectRoot);
    const gitignore = nextConfig.index.followGitignore ? createGitignoreMatcher(root) : undefined;
    const isControlFile = (filePath: string): boolean => {
      const absolute = path.resolve(root, filePath);
      return absolute === path.join(root, ".mdgraph", "config.json")
        || Boolean(gitignore && path.basename(absolute) === ".gitignore" && isPathInsideOrEqual(root, absolute));
    };
    const candidate = chokidar.watch(".", {
      cwd: root,
      ignored: createWatchIgnoreMatcher(root, documentExcludePatterns(nextConfig), nextConfig.index.parseMdx, isControlFile, gitignore),
      ignoreInitial: true,
      followSymlinks: false,
      persistent: true,
      usePolling: options.usePolling ?? false,
      awaitWriteFinish: { stabilityThreshold: 100, pollInterval: 50 }
    });
    bindWatcher(candidate, isControlFile);
    return { candidate, gitignore };
  };

  let watcher: ReturnType<typeof createWatcher>;
  const onAncestorFileChanged = (): void => {
    if (ready && !closed && watcher.gitignore?.rulesChanged()) void reloadWatchRules();
  };
  const updateAncestorWatches = (files: readonly string[]): void => {
    const next = new Set(files);
    for (const file of watchedAncestorFiles) {
      if (next.has(file)) continue;
      unwatchFile(file, onAncestorFileChanged);
      watchedAncestorFiles.delete(file);
    }
    // A file watch survives both deletion and recreation without scanning the parent directory.
    for (const file of next) {
      if (watchedAncestorFiles.has(file)) continue;
      watchFile(file, { interval: 100 }, onAncestorFileChanged);
      watchedAncestorFiles.add(file);
    }
  };
  const reloadWatchRules = async (): Promise<void> => {
    if (closed) return;
    if (reloadInFlight) {
      reloadQueued = true;
      return reloadInFlight;
    }
    reloadInFlight = Promise.resolve().then(async () => {
      let replacement: typeof watcher | undefined;
      try {
        const nextConfig = loadConfig(projectRoot);
        replacement = createWatcher(nextConfig);
        await waitForReady(replacement.candidate);
        if (closed) {
          await replacement.candidate.close();
          return;
        }
        const previous = watcher;
        // Keep the previous watch registered until this one is ready. Events in
        // the overlap simply coalesce through the existing debounce queue.
        watcher = replacement;
        replacement = undefined;
        config = nextConfig;
        updateAncestorWatches(watcher.gitignore?.ancestorFiles ?? []);
        if (watcher.gitignore?.rulesChanged()) reloadQueued = true;
        scheduleIndex();
        await previous.candidate.close();
      } catch (error) {
        await replacement?.candidate.close();
        // Invalid transient config must not drop the current watcher. A later
        // valid write will retry this path and index success restores health.
        health.recordError(error, "indexing");
        notifyError(options.onError, error);
      } finally {
        reloadInFlight = undefined;
        if (reloadQueued && !closed) {
          reloadQueued = false;
          void reloadWatchRules();
        }
      }
    });
    return reloadInFlight;
  };

  try {
    watcher = createWatcher(config);
  } catch (error) {
    health.recordError(error, "startup");
    notifyError(options.onError, error);
    health.close();
    throw error;
  }

  try {
    updateAncestorWatches(watcher.gitignore?.ancestorFiles ?? []);
    await waitForReady(watcher.candidate);
    ready = true;
    health.recordReady();
    if (watcher.gitignore?.rulesChanged()) await reloadWatchRules();
    await runIndex();
  } catch (error) {
    closed = true;
    health.recordError(error, "startup");
    notifyError(options.onError, error);
    updateAncestorWatches([]);
    await watcher.candidate.close();
    health.close();
    throw error;
  }

  return {
    getHealth: () => health.snapshot(),
    close: async () => {
      closed = true;
      updateAncestorWatches([]);
      if (timer) {
        clearTimeout(timer);
        timer = undefined;
      }
      try {
        if (activeIndex) {
          await activeIndex;
        }
        if (reloadInFlight) {
          await reloadInFlight;
        }
      } finally {
        await watcher.candidate.close();
        health.close();
      }
    }
  };
}

function createWatchIgnoreMatcher(
  root: string,
  patterns: readonly string[],
  watchesMdx: boolean,
  isControlFile: (filePath: string) => boolean,
  gitignore: ReturnType<typeof createGitignoreMatcher> | undefined
): (candidatePath: string, stats?: Stats) => boolean {
  return (candidatePath, stats) => {
    const absolutePath = path.isAbsolute(candidatePath) ? candidatePath : path.resolve(root, candidatePath);
    const relativePath = path.relative(root, absolutePath);
    if (stats?.isSymbolicLink()) return true;
    if (!relativePath || isControlFile(absolutePath)) return false;
    if (!isPathInsideOrEqual(root, absolutePath)) return true;

    const normalizedPath = relativePath.split(path.sep).join("/");
    // Keep the directory traversable so chokidar can observe config.json even
    // though normal MDGraph artifacts remain ignored below it.
    if (normalizedPath === ".mdgraph") {
      return false;
    }
    if (patterns.some((pattern) => (
      path.matchesGlob(normalizedPath, pattern)
      || path.matchesGlob(`${normalizedPath}/`, pattern)
    ))) {
      return true;
    }
    if (gitignore?.ignores(absolutePath, stats?.isDirectory())) return true;

    if (stats && !stats.isDirectory()) {
      return !normalizedPath.toLowerCase().endsWith(".md")
        && !(watchesMdx && normalizedPath.toLowerCase().endsWith(".mdx"));
    }
    return false;
  };
}

function notifyIndexed(onIndexed: WatchProjectOptions["onIndexed"], result: IndexResult): void {
  try {
    onIndexed?.(result);
  } catch {
    // User callbacks must not break watcher cleanup or future indexing.
  }
}

function notifyError(onError: WatchProjectOptions["onError"], error: unknown): void {
  try {
    onError?.(error instanceof Error ? error : new Error(String(error)));
  } catch {
    // User callbacks must not break watcher cleanup or future indexing.
  }
}

function waitForReady(watcher: FSWatcher): Promise<void> {
  return new Promise((resolve, reject) => {
    const cleanup = (): void => {
      watcher.off("ready", onReady);
      watcher.off("error", onError);
    };
    const onReady = (): void => {
      cleanup();
      resolve();
    };
    const onError = (error: unknown): void => {
      cleanup();
      reject(error instanceof Error ? error : new Error(String(error)));
    };
    watcher.once("ready", onReady);
    watcher.once("error", onError);
  });
}
