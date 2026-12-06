---
title: Operations
type: runbook
status: active
defines:
  - MDGraphOperations
source_refs:
  - src/indexer.ts
  - src/parser/parse-cache.ts
  - src/parser/document-identities.ts
  - src/scanner/gitignore.ts
  - src/watcher/file-watcher.ts
  - src/watcher/watch-health.ts
  - src/semantic/status.ts
---

# Operations

Operational runbook for index freshness, incremental consistency, parse caching, file watching, Ollama recovery, read-only MCP serving, and Node.js runtime requirements.

---

## Index and Freshness Checks

Verify state before relying on an unfamiliar or long-running project index:

```bash
mdgraph status --freshness --path "/path/to/project"
mdgraph status --storage --path "/path/to/project"
mdgraph doctor --path "/path/to/project"
```

- `stale` means disk Markdown files have been added, modified, or deleted since the last index—run `mdgraph index`.
- `doctor` health predicates and `relationships derive` require a `fresh` index and refuse mixed-time conclusions.

---

## Incremental Consistency and Parse Caching

### 1. Incremental sync vs. automatic rebuilds

- **Hash-based incremental sync**: `mdgraph index` hashes current file bytes and updates only changed or removed documents, their FTS entries, vectors, and affected edges.
- **Project-wide link reconciliation**: Incremental runs still reconcile links and alias ambiguity against all parsed documents, so adding or removing one file updates references across untouched files.
- **Extraction config tracking**: SQLite metadata stores extraction settings and a commit generation. Changing `docs`, `index`, or `entities` triggers a graph rebuild (preserving unaffected derived `RELATED_TO` edges if vector config is unchanged), whereas query-only changes (`search.*`) do not rebuild.
- **Explicit full rebuild**: Run `mdgraph index --full` after changing embedding model/dimensions, to wipe all derived `RELATED_TO` edges, or to `VACUUM` deleted SQLite pages.

### 2. Local parse cache & concurrency

- **Bounded parse cache**: Incremental runs reuse parsed AST/link records from `.mdgraph/parse-cache` (capped at `8 MiB`) on exact path, byte-hash, and parser-revision matches, then re-resolve links across the project. `index --full` reparses from source.
- **Concurrent commit retry**: If another process commits while an index is running (generation mismatch), MDGraph rescans once; repeated contention returns an explicit retryable error.
- **Isolated parse failures**: If one Markdown file fails to parse, MDGraph skips it while retaining its prior graph records. Once repaired—even if restored to its previous bytes—the next scan reconciles its links cleanly.

### 3. Duplicate document IDs & `.gitignore` rules

- **Duplicate front-matter `id`**: Conflicting files are all retained with distinct path-derived graph IDs; `doctor` reports conflicting files and ambiguous links. Disambiguate references by writing exact relative paths with extensions.
- **Ordered `.gitignore` stack**: With `index.followGitignore: true`, scanning and watching apply `.gitignore` files from the Git repo root (or project root outside Git) down to each document's directory for both tracked and untracked Markdown. To re-include a file via `!pattern`, ensure its parent directory is not excluded wholesale first.

---

## Watch Mode and Health States

Both standalone `watch` and default `serve --mcp` keep the index current automatically:

```bash
mdgraph watch --path "/path/to/project"
mdgraph serve --mcp --path "/path/to/project"
```

- **Hash deduplication & live config reload**: Native events whose byte hash matches the last successful index do not trigger reindexing. Editing `.mdgraph/config.json` (including `parseMdx`) or `.gitignore` starts a replacement watcher before closing the old one; invalid config keeps the old watcher running in `degraded` health until fixed.
- **In-process health snapshot**: Integrated MCP exposes health via `mdgraph_status` (`structuredContent.watchHealth`), lasting for the watcher process lifetime:

| State | Meaning | Operator action |
|---|---|---|
| `starting` | Watch registration or initial indexing in progress | Wait for `healthy` or inspect startup failure |
| `healthy` | Active registration and latest index succeeded | None |
| `degraded` | Indexing failed, or native watch coverage became unreliable (`coverageReliable: false`) | Inspect `lastError`; indexing failures recover on next success, whereas OS watch errors require restarting the process |
| `failed` | Startup could not establish reliable watch coverage | Fix reported permissions/limits before relying on watch mode |

> **Runtime OS watch errors**: Startup registration errors are fatal. Runtime errors like `ENOSPC` or `EMFILE` set `coverageReliable: false`; even if a subsequent manual or triggered index succeeds, missed native events cannot be proved recovered, so health remains `degraded` until restart.

### Polling fallback

When OS watch limits cannot be raised or native events are unreliable on virtual/network filesystems, opt into polling explicitly (never auto-enabled due to higher I/O and CPU cost):

```bash
mdgraph watch --poll --path "/path/to/project"
mdgraph serve --mcp --watch-poll --path "/path/to/project"
```

---

## Semantic Provider Recovery (Ollama)

Inspect provider state and vector coverage with:

```bash
mdgraph semantic status --path "/path/to/project"
```

| Condition | Query behavior | Recovery |
|---|---|---|
| Unavailable, timeout, or invalid response | `search` / `context` fall back to FTS5/entity/graph with `semanticDiagnostic` | Restore Ollama/model and retry (`embedding.timeoutMs` covers headers + full body) |
| Provider, model, or dimensions changed | Status reports `needs_reindex` | Run `mdgraph index --full --semantic --path "/path/to/project"` |
| Semantic indexing failed | Prior graph stays intact (embedding completes before DB mutation) | Fix provider and rerun indexing |
| Incomplete vector coverage | Semantic queries degrade; `relationships derive` refuses writes | Rebuild a complete semantic index |

---

## Read-Only MCP and Root Boundaries

- **Served root enforcement**: `serve --mcp` resolves the realpath of `--path` and enforces that `initialize` roots and tool `projectPath` arguments stay inside it. Symlinks pointing outside the root do not grant cross-project access; launch a separate MCP server for another repository.
- **Read-only snapshot serving (`serve --mcp --no-watch`)**: Opens existing indexes read-only (usable with a separate `watch` process or read-only mounts). Each tool call reads a fresh private copy of the database and committed WAL in the OS temp directory (cloned on write where supported) and cleans up afterward.
- **Migrating older indexes**: Compatible old indexes remain readable. If a query hits a missing table/column in an older `graph.db`, copy the Markdown files and `.mdgraph/config.json` to a writable directory without the old database, run `mdgraph index`, and serve from there.

---

## Node.js Requirements & Artifact Safety

- **FTS5 requirement**: A `>= 22.5.0` version number alone is not enough—`node:sqlite` must include FTS5. Stock Node `22.5.0` and `22.13.0` builds may lack it, whereas `22.23.2` and `26.5.0` pass the full suite. MDGraph checks capability before writing schema and emits `sqlite_fts5_unavailable` if missing.
- **Repository hygiene**:
  - Keep `.mdgraph/graph.db`, `.mdgraph/parse-cache/`, `.mdgraph/bundles/private/`, and reports with local paths out of version control.
  - Keep `.mdgraph/config.json` tracked (URLs with embedded credentials in `embedding.endpoint` are rejected).
  - External integrations should consume `export graphjson`, not rely on SQLite internal tables or `rowid` values.
