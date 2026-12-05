---
title: Operations
type: runbook
status: active
defines:
  - MDGraphOperations
source_refs:
  - src/indexer.ts
  - src/watcher/file-watcher.ts
  - src/watcher/watch-health.ts
  - src/semantic/status.ts
---

# Operations

This guide covers index freshness, watch coverage, semantic-provider recovery, and local artifact safety for long-running MDGraph use.

## Index and Freshness Checks

Use explicit status checks before relying on an unfamiliar or long-running project index:

```bash
mdgraph status --freshness --path /path/to/project
mdgraph status --storage --path /path/to/project
mdgraph doctor --path /path/to/project
```

`status --freshness` compares current Markdown files with indexed paths and hashes. A `stale` result means query results may reflect older graph state; run `mdgraph index`. Doctor health predicates and derived-relationship generation require a fresh index and refuse mixed-time conclusions.

Incremental indexing updates changed and deleted documents, their FTS records, vectors, and connected derived edges. Use `index --full` when the embedding profile changes, when storage needs rebuild/compaction, or when a clean reconstruction is operationally preferable.

## Watch Modes

Standalone watch mode and integrated MCP serving keep the index current:

```bash
mdgraph watch --path /path/to/project
mdgraph serve --mcp --path /path/to/project
```

Native Markdown change events are compared with the last successfully indexed file-content hash. Unchanged content does not trigger another index callback; real edits, additions, removals, and configuration changes retain their update flow. Events arriving during indexing are checked after that attempt finishes.

The watcher exposes an in-process health snapshot through `WatchHandle.getHealth()`. Integrated MCP serving adds it to `mdgraph_status.structuredContent.watchHealth`.

| State | Meaning | Operator action |
|---|---|---|
| `starting` | Watch registration or initial setup is in progress. | Wait for healthy state or startup failure. |
| `healthy` | Registration is active and the latest index attempt succeeded. | No action. |
| `degraded` | Indexing failed, or native watch coverage is no longer reliable. | Inspect the last error; reindex or restart after fixing the cause. |
| `failed` | Startup could not establish reliable watch coverage. | Fix the reported error before relying on watch mode. |

The snapshot includes last successful index time, last error, failure phase and normalized code, consecutive indexing failures, coverage reliability, polling state, and closure state. It lasts for the watcher process; restart creates a new health lifecycle.

Startup registration errors are fatal. A later successful index can recover an indexing failure. Runtime watch errors such as `ENOSPC` or `EMFILE` set `coverageReliable: false`; a successful manual or triggered index does not prove missed native events are recovered, so health remains degraded until restart.

## Polling Fallback

Native filesystem events are the default. If operating-system watch limits cannot be raised or native events are unreliable, explicitly enable polling:

```bash
mdgraph watch --poll --path /path/to/project
mdgraph serve --mcp --watch-poll --path /path/to/project
```

Polling is never activated automatically because it can increase I/O and CPU use. Prefer fixing the operating-system resource limit for large, long-running repositories when possible; use polling when that is not under your control.

## Semantic Provider Recovery

Check provider and vector state with:

```bash
mdgraph semantic status --path /path/to/project
```

| Condition | Query behavior | Recovery |
|---|---|---|
| Provider unavailable, timeout, or invalid response | Search/context fall back to FTS5/entity/graph and report `semanticDiagnostic`. | Restore the service/model, then retry; the lexical result remains usable. |
| Provider/model/dimensions changed | Status reports that reindexing is needed. | Run `mdgraph index --full --semantic`. |
| Semantic indexing fails | The existing graph remains intact because embedding completes before mutation. | Fix the provider and rerun indexing. |
| Vector coverage is incomplete | Semantic queries degrade; relationship derivation refuses mutation. | Rebuild a complete semantic index. |

`local-hash` does not require an external service, but it is only a lexical feature hash. It cannot satisfy semantic-model gates for derived relationships.

## Derived Relationship Refresh

Derived `RELATED_TO` edges are disposable, non-authoritative state. Changes to a document remove touching derived edges; a full rebuild removes all of them. After a successful full semantic index, run a dry derivation and then explicitly refresh the layer if desired. See [Structured Query and Relationships](Structured_Query_and_Relationships.md#derived-related-document-relationships).

## Local and Release Artifacts

- Keep `.mdgraph/graph.db`, bundles, reports containing local paths, and private evaluation corpora out of source control and release archives.
- Keep `.mdgraph/config.json` trackable when it contains no credentials; endpoint URLs with embedded credentials are rejected.
- Use GraphJSON for the documented structural exchange format instead of depending on SQLite internals.
- Before publishing MDGraph itself, run the [Release Checklist](Release_Checklist.md), inspect `npm pack --dry-run --json`, and verify the packed package rather than assuming repository contents equal npm contents.

## Served roots and embedding deadlines

MCP checks the real filesystem targets of project roots, configuration, and SQLite storage. Links within the served root remain usable, including starting the server through a linked root. To access an external project, start a separate server with `--path` pointing to that project. A link inside the served root does not grant access to an external target.

`embedding.timeoutMs` covers response headers and the complete response body, including error responses. A timeout degrades search/context to lexical and graph retrieval; an indexing failure preserves the previous graph. Retry after the local service recovers.

## Incremental consistency and watch configuration

Indexing records extraction settings and a generation in SQLite metadata. Changes to extraction settings rebuild the affected graph; query-only settings do not. Incremental updates reconcile deterministic relationships against all parsed documents so alias ambiguity changes are reflected even in untouched documents. Unchanged chunk vectors are reused for matching provider/model/dimensions and content. An explicit full rebuild clears derived relationships; automatic extraction rebuilds preserve unaffected derived relationships when their vector profile is unchanged.

Concurrent index commits detect a changed generation and rescan once; repeated contention reports an error and can be retried. Parser failures retain the previous document and its graph, report skipped files, and leave incomplete extraction rebuilds pending. Fix the reported Markdown and rerun indexing before relying on that content.

Incremental indexing reads and hashes the current bytes of each Markdown file. A bounded local cache in `.mdgraph/parse-cache` reuses parsed headings, links, and other syntax records for an exact path and content match. Graph relationships are resolved again across the project. The cache can occupy up to 8 MiB. A full index reparses source files. When the cache is missing or unusable, indexing parses the source normally and saves reusable entries where possible.

Each file with a duplicate front matter `id` stays indexed, with its own sections and a graph ID derived from its exact path. A conflict appearing or clearing can change these graph IDs. Use a filename with its extension and exact capitalization to select a document. `doctor` lists conflicting files and ambiguous references. Indexing creates the relationship once the reference has a unique target.

With `index.followGitignore` enabled, scanning and watching apply ordered `.gitignore` rules from the repository root through the document's directory. In projects outside Git, the stack begins at the project root. For example, `drafts/*` followed by `!drafts/keep.md` includes the exception. A rule that excludes `drafts/` itself requires reopening the directory before a child can be included. Rules apply to tracked and untracked Markdown alike. MDGraph's include patterns and built-in or configured exclusions still apply.

Watch reloads configuration and `.gitignore` rules, including the MDX switch. The replacement watcher becomes ready before the old one closes. Invalid configuration retains the old watch and reports degraded health; correcting the configuration triggers recovery.

`serve --mcp --no-watch` opens the existing index for reading. Each MCP tool request reads a fresh private snapshot of the database and its committed WAL, so the source directory can be read-only and a separate `mdgraph watch` process can maintain a live index. The snapshot uses the system temporary directory for the duration of the query. The filesystem can clone the database on write when available, otherwise the snapshot requires space for a copy. A compatible old index can be queried directly. If a query needs a missing table or column, copy the Markdown and project configuration to a writable directory without the old `graph.db`, run `mdgraph index --path <copy>`, then point the MCP server at that copy.

The first index after the heading-anchor update rebuilds the graph so each section has a unique ID. During incremental indexing, an open reader can keep its previous SQLite snapshot while new readers see the commit. If parsing temporarily fails, the next successful scan reconciles links even when the repaired file matches its last indexed content.

## Node.js build requirements

The runtime must provide `node:sqlite` with FTS5; a version number of 22.5.0 alone is insufficient. Node 22.23.2 and 26.5.0 pass the full local test suite. Tested stock 22.5.0 and 22.13.0 builds lack FTS5; adding the experimental SQLite flag alone does not supply it. MDGraph checks the actual capability before applying its persistent schema and reports `sqlite_fts5_unavailable` with upgrade guidance. A build that supplies FTS5 through an extension remains usable.

The early-runtime CI job exercises SQLite compatibility and missing-capability recovery; it is not a full-product support claim for stock Node 22.5.0. Windows validation is covered by CI and must be checked on the corresponding commit before a cross-platform release claim.
