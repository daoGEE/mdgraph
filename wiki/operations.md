---
wiki_id: operations
evidence_hash: abb2c7257cbdc74a3d86172519dd95abb253ba0f7eb91a9f65d70b6316117564
source_docs:
  - docs/ZH/Operations.md
  - docs/EN/Operations.md
  - agent-pack/prompts/status-doctor.md
  - docs/EN/Release_Checklist.md
  - docs/ZH/Release_Checklist.md
  - agent-pack/README.md
  - CHANGELOG.md
  - docs/EN/Evaluation_Questions.md
  - docs/EN/Output_Contracts.md
  - docs/EN/Public_Contracts.md
  - docs/EN/README.md
  - docs/EN/Retrieval_and_Context.md
source_refs:
  - server.json
  - src/bin/mdgraph.ts
  - src/bundle/bundle.ts
  - src/db/connection.ts
  - src/db/schema.sql
  - src/extraction/entity-extractor.ts
  - src/indexer.ts
  - src/mcp/tools.ts
  - src/query/context-builder.ts
  - src/query/search.ts
  - src/scanner/gitignore.ts
  - src/semantic/ollama-provider.ts
  - src/semantic/provider.ts
  - src/semantic/status.ts
  - src/types.ts
  - src/watcher/file-watcher.ts
  - src/watcher/watch-health.ts
  - src/wiki/wiki-dependencies.ts
  - src/wiki/wiki-domains.ts
  - src/wiki/wiki-evidence.ts
---

# Operations and Troubleshooting

## Check operational state

Start with lightweight availability and freshness:

```bash
mdgraph status --freshness --path /project
```

Use `status --storage --freshness --json` when database growth, WAL state, edge distribution, or vector storage needs inspection. Use `doctor --json` for full content-hash freshness and documentation-health conclusions.

## Keep the index fresh

`mdgraph serve --mcp` performs one index and starts integrated watch mode by default. Native file events are the normal path. Polling is explicit because it increases I/O and CPU:

```bash
mdgraph serve --mcp --watch-poll --path /project
mdgraph watch --poll --path /project
```

Use `serve --mcp --no-watch` to query an existing index without writing to the project's database. Each request reads a private temporary snapshot of the committed graph, including changes still in the WAL. To create or refresh the index, run indexing separately:

```bash
mdgraph index --path /project
mdgraph serve --mcp --no-watch --path /project
```

The MCP Registry entry uses `serve --mcp --path <project_directory>` over stdio. To serve an archive read-only, add `--no-watch` to the client's launch arguments.

A separately supervised `mdgraph watch --path /project` can also keep the index current for the read-only server. When a project sits below the repository root, the watcher checks ancestor `.gitignore` files individually so edits, deletion, and recreation update the index.

Compatible older indexes remain readable. If an older index lacks objects required by a query, copy the Markdown and project configuration into a writable project directory without the old `.mdgraph/graph.db`. Build an index there with `mdgraph index --path /copy`, then serve it with `mdgraph serve --mcp --no-watch --path /copy`.

## Interpret watcher failures

Watcher health distinguishes startup, runtime-resource, and indexing failures. Startup registration failures such as permission or descriptor exhaustion are fatal. Runtime resource failures make coverage unreliable until restart. An indexing failure can recover after a later successful update.

When native watching fails:

1. Read the reported code and phase.
2. Fix permissions or resource limits when possible.
3. Restart the watcher after runtime coverage loss.
4. Opt into polling only when native events remain unavailable.

Watch mode reloads project configuration and `.gitignore` rules. If a configuration edit is invalid, the existing watcher stays active and status reports degraded health. Correct the configuration to let the watcher recover.

## Semantic provider failures

The default deterministic retrieval path needs no external provider. When an optional provider is configured, query-time unavailability, timeout, invalid response, missing model, or incomplete coverage produces a diagnostic and falls back to lexical/entity/graph retrieval.

Explicit semantic indexing is stricter: embeddings complete before graph replacement. A provider error leaves the previous index intact. Check `mdgraph semantic status` for capability, endpoint availability, vector profile, and reindex guidance.

## Stale indexes and document health

- `status --freshness` is a quick path/mtime check.
- `doctor --json` performs content-hash and graph health checks.
- `doctor --changed` and `doctor --since <ref>` scope findings to Git changes while retaining explicit scope metadata. Scoping works from repository subdirectories and preserves Unicode paths and renames. Historical comparisons with `diff` also preserve these paths and renames.
- Reindex after Markdown changes; use `index --full` when a rebuild and compaction are required.

When upgrading an index from before the unique-anchor and duplicate-ID fixes, the next `mdgraph index` rebuilds the extraction results. Review skipped paths and rerun after repairing them. A parser failure keeps the last successfully indexed content available, and the next complete scan reconciles its relationships.

Doctor reports duplicate document identities and ambiguous links with candidate paths. Use the exact project-relative path, including extension and case, to distinguish candidates. Update the source reference or assign distinct front matter IDs, then reindex. When the problem is an ignored file, check the ordered `.gitignore` rules from the repository root to the file's directory. An exception for a file under an excluded directory also needs a rule that reopens the parent.

Use `bundle create` for a private copy of the local graph. The bundle uses a consistent SQLite snapshot that includes committed WAL changes. Run `bundle verify` to check its manifest, database, hashes, and freshness against the workspace when available.

## Wiki recovery

`wiki status` gives every non-current page a reason and recovery action. Regenerate a stale plan before accepting a new evidence hash. Create missing pages from their brief. Review orphaned pages manually. `wiki verify` exits non-zero for missing, stale, orphaned, unsafe-source, or unresolved-link failures but never edits files.

See [Core Workflows](core-workflows.md) for normal operation and [Reference](reference.md) for exact output contracts.

## Interpret Wiki changes

`changes` lists modified, deleted, or unavailable dependencies. `selectionChanges` lists page front-matter sources added to or missing from the plan. Review the selections, refresh the index/plan, and update affected prose. A new unrelated document can require plan review while unaffected pages remain current.

`current` means recorded dependencies and maintenance fields match. `wiki verify` checks maintenance and evidence only; it does not evaluate the truth of prose. If an update is unsuitable, restore the preserved plan/page copy. If a source is unavailable, restore it or explicitly revise the selected dependency before refreshing the plan.

If indexing reports `sqlite_fts5_unavailable`, switch to a Node.js build with FTS5, such as 22.23.2 or 26.5.0, then rerun `mdgraph index`. MDGraph checks the runtime capability before applying persistent schema changes.
