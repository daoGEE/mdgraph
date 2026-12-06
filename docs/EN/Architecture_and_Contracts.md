---
title: Architecture and Public Contracts
type: design
status: active
defines:
  - MDGraphArchitectureEN
  - MDGraphPublicContractsEN
implements:
  - src/indexer.ts
  - src/db/repositories.ts
  - src/query/context-builder.ts
  - src/wiki/wiki-plan.ts
  - src/wiki/wiki-status.ts
source_refs:
  - src/db/schema.sql
  - src/types.ts
  - src/bin/mdgraph.ts
  - src/mcp/tools.ts
  - src/export/graphjson.ts
  - src/analysis/doctor.ts
---

# Architecture and Public Contracts

Implemented pipeline, SQLite schema, CLI/MCP JSON contracts with examples, and compatibility guarantees anchored to `1.0.0`.

---

## Pipeline & Module Map

MDGraph executes a deterministic, one-way pipeline:

```text
scanner -> parser -> extraction / resolution -> SQLite storage -> query engine -> CLI / MCP
```

| Area | Path | Responsibility |
|---|---|---|
| CLI | `src/bin/mdgraph.ts` | Command registration, argument validation, and text/JSON formatters |
| Config | `src/config/load-config.ts` | Default config, `.mdgraph/config.json` initialization, `.gitignore` rules, and bounds |
| Scanner | `src/scanner/file-scanner.ts`, `src/scanner/gitignore.ts` | Candidate discovery via globs, ordered `.gitignore` rules, and size limits |
| Parser | `src/parser/*` | Front matter, Markdown AST, sections, code blocks, links/WikiLinks, and local parse cache |
| Extraction | `src/extraction/*` | Deterministic entity extraction and graph record assembly |
| Resolution | `src/resolution/*` | Markdown/WikiLink target resolution and retained snapshot tracking |
| Storage | `src/db/*` | `node:sqlite` connection, schema check, incremental/full transactions, FTS5, and storage diagnostics |
| Query | `src/query/*` | RRF ranking, context packing, Knowledge Cards, node traversal, structured query, and `trace` |
| Semantic | `src/semantic/*` | Provider registry, compatibility `local-hash`, opt-in Ollama adapter, and Float32 vector codec |
| Relationships | `src/relationships/derive-related.ts` | Gated centroid/evidence/reciprocal-neighbor `RELATED_TO` derivation |
| Analysis | `src/analysis/*` | `doctor` rules, Git-scoped diagnostics (`--changed` / `--since`), and freshness checks |
| Wiki | `src/wiki/*` | Deterministic `WikiPlan`, evidence briefs, status reporting, and read-only verification |
| Interop & CI | `src/diff/*`, `src/bundle/*`, `src/export/*`, `src/reporting/*` | Git graph diff, private bundles, GraphJSON/Mermaid/docs-site/source-bridge, CI reports |
| Evaluation | `src/evaluation/*`, `src/benchmark/*` | Alpha/CJK retrieval suites and structured agent run-record aggregation |
| MCP | `src/mcp/*` | Newline-delimited JSON-RPC stdio server, 5 tool handlers, and root confinement |
| Watcher | `src/watcher/*` | Chokidar debounced incremental indexing, live config reload, and health snapshots |

---

## SQLite Data Model

Stored at `.mdgraph/graph.db` using WAL mode and foreign-key cascades ([src/db/schema.sql](../../src/db/schema.sql)):

| Table | Role |
|---|---|
| `schema_metadata` | Stores `schema_version` (currently `1`), MDGraph version, update time, and `current`/`legacy` baseline |
| `schema_migrations` | Reserved audit table for future migrations |
| `documents` | One row per Markdown file (`id`, relative `path`, `title`, `type`, `status`, `hash`, `trust_tier`, `updated_at`, metadata) |
| `sections` | Heading-bounded regions with `anchor`, heading level, `start_line`–`end_line`, and `content` |
| `chunks` | Section text chunks for search and context packing |
| `chunks_fts` | External-content FTS5 table (`unicode61`) keyed by `chunks.rowid`; augments CJK terms in index only |
| `chunk_vectors` | Optional local embeddings keyed by `chunk_id` as `Float32` BLOB rows |
| `entities` | Deduplicated entities (`normalized_name`, `kind`) |
| `source_refs` | Referenced source/script/config paths |
| `edges` | Directed relationships (`from_id`, `to_id`, `kind`, `weight`, `confidence`, `provenance`, metadata) |

> **Schema version gate**: Databases declaring a future `schema_version` fail cleanly before applying local schema SQL; pre-metadata databases are tagged `legacy`.

---

## Key Architectural Tradeoffs

- **Provider isolation**: `local-hash` is a lexical compatibility hash. Real semantic retrieval requires Ollama and degrades gracefully to lexical/entity/graph search with `semanticDiagnostic` whenever unavailable.
- **Derived & reserved edges**: `RELATED_TO` is only emitted by explicit `relationships derive` and excluded from `doctor` orphan/weak-link counts. `SAME_AS` and `CONTRADICTS` remain `reserved`; contradiction-like signals stay in `doctor` warnings.
- **Read-only interop**: `export graphjson` omits chunk/section prose, vectors, and absolute roots; `import graphjson --verify` validates structure and `graphHash` without merging into `.mdgraph/graph.db`.
- **Private bundles**: `bundle create` produces local `.mdgraph/bundles/private/` snapshots containing a full `VACUUM INTO` copy of `graph.db` (including section and chunk prose) plus config and reports, not sanitized public exports.

---

## JSON Output Contracts & Examples

Top-level shapes below are governed by the contract ledger; nested graph records match [src/types.ts](../../src/types.ts).

### 1. `context --json` & `mdgraph_context` (example)

```json
{
  "query": "ENOSPC",
  "maxChars": 28000,
  "usedChars": 1180,
  "packing": {
    "strategy": "mmr-style-document-round-robin"
  },
  "items": [
    {
      "nodeId": "sec:...",
      "documentId": "doc:...",
      "sectionId": "sec:...",
      "anchor": "watch-mode-and-health-states",
      "path": "docs/EN/Operations.md",
      "title": "Operations",
      "heading": "Watch Mode and Health States",
      "lines": { "start": 74, "end": 94 },
      "reason": "FTS5 content match; RRF fusion (fts#1)",
      "matchedEntities": [],
      "sourceRefs": ["src/watcher/file-watcher.ts"],
      "riskNotes": [],
      "truncated": false,
      "content": "..."
    }
  ]
}
```

- **Recovery fields**: `nodeId`, `documentId`, `sectionId`, `anchor`, `lines`, and `truncated` allow direct follow-ups via `node`, `trace`, or raw file reads. `usedChars` counts UTF-16 characters across packed `content` and optional `cardSummary` only.
- **Graph expansion & preferences**: Expanded items include `edgePath` steps (`fromId`, `fromLabel`, `edgeFromId`, `edgeToId`, `edgeKind`, `toId`, `toLabel`, `traversalDirection`, `confidence`, `provenance`). `--prefer-type` appends `preferred document type: <type>` to the promoted item's `reason`.
- **Optional fields**: `--packing mmr` adds `similarity`, `mmrLambda`, and `redundancySkippedItems` to `packing`; `--debug` adds `debug` scoring diagnostics; semantic fallback adds `semanticDiagnostic`.

### 2. `search --json`

- Default returns an array of `{ document, section?, score, reason, content, matchedEntities, semantic? }`.
- `--explain` returns `{ query, limit, queryMode, entityCandidates, ftsQuery, semanticEnabled, semanticActive, ranking: { fusion, fusionK, channels, optionalReranker }, matchedEntities, semanticDiagnostic?, results }`. In non-explain mode, semantic degradation writes to `stderr` to preserve the array contract.

### 3. `node --json` & `mdgraph_node`

```json
{
  "id": "doc:...",
  "label": "docs/EN/Operations.md",
  "kind": "document",
  "data": { "...": "GraphDocument / GraphSection / GraphEntity / SourceRef" },
  "card": {
    "nodeId": "doc:...",
    "kind": "document",
    "label": "docs/EN/Operations.md",
    "summary": "...",
    "definitions": [],
    "sourceRefs": [],
    "relatedDocuments": [],
    "evidence": [],
    "nextReads": []
  },
  "traversal": {
    "direction": "in",
    "depth": 2,
    "limit": 50,
    "truncated": false,
    "paths": []
  }
}
```

- `card` obeys a `4,000`-character JSON budget and tags references with `association: "direct" | "inherited" | "related"`, `originNodeId`, and optional `viaNodeId`. `chunk` nodes omit `card`.
- Passing traversal flags attaches `traversal`, sorted by hop count and recording `viaDocument` when bridging through another section of the same document.
- Missing or ambiguous lookups return `{ error: "ambiguous_document" | "ambiguous_section" | "not_found", query, candidates? }`.

### 4. `trace --json` & `export mermaid trace --json`

- `trace --json` returns `{ from, to, found, steps, message? }`; ambiguous endpoints return `found: false` with candidate paths in `message`.
- `export mermaid trace --json` returns `{ format: "mdgraph-mermaid", formatVersion: 1, diagramType: "trace", found, diagram, trace }`.

### 5. `index --json` & `status --json`

- `index --json`: `{ files, changed, deleted, unchanged, skipped, skippedFiles, mode, counts }`.
- `status --json`: `{ indexed: false, projectRoot, database }` when unindexed, or direct `counts` (`documents`, `sections`, `entities`, `sourceRefs`, `edges`, `chunks`, `vectors`) when indexed. `--freshness` wraps `{ counts, freshness }`; `--storage` adds `storage` (`database`, `objects`, `pathGroups`, `edgeKinds`, `highDegreeNodes`, `vectors`).

### 6. `doctor --json`

- **Top-level fields**: `projectRoot`, `summary`, `staleIndex`, issue arrays (`orphanDocs`, `deadLinks`, `staleSourceRefs`, `missingDefinitions`, `weaklyLinkedDocs`, `possibleContradictions`, `contentRisks`, `frontmatterDiagnostics`), typed `warnings` (`code`, `severity`, `message`, `evidence`, `affectedNodes`, `remediation`), `health` (`graph` & `storage`), and `scope` (`mode`, `baseRef`, `changedPaths`, `deletedPaths`, `renamedPaths`, `untrackedPaths`, `globalHealthIncluded`) when `--changed` or `--since` is used.
- Duplicate identities and ambiguous links add `summary.duplicateDocumentIdentities` / `summary.ambiguousReferences` and list `retainedCandidatePaths` when applicable.
- `--strict` exits non-zero on any summary issue count `> 0` (excluding `documents` and advisory `contentRisks`); `--fail-on <error|warn|info>` exits non-zero based on warning severity (`content.risk` is reported as `info`).

### 7. Other Workflow JSON Contracts

| Command | Top-level fields | Notes |
|---|---|---|
| `usage --json` | `projectRoot`, `commonOptions`, `workflows` | Read-free; never touches DB |
| `semantic status --json` | `projectRoot`, `state`, `enabled`, `provider`, `model`, `dimensions`, `endpointLocality` (optional), `providerSupported`, `capability`, `runtimeStatus`, `indexed`, `chunks`, `vectors`, `vectorStorageFormat`, `indexedProviders`, `guidance` | `state`: `disabled \| not_indexed \| ready \| unsupported_provider \| needs_reindex` |
| `query --json` (exp.) | `query`, `ast`, `execution`, `total`, `returned`, `truncated`, `items` | `execution.strategy`: `parameterized-sql` or `parameterized-hybrid-doctor` |
| `relationships derive --json` (exp.) | `algorithmVersion`, `generatedAt`, `provider`, `model`, `dimensions`, `options`, `qualityGate`, `corpus`, `relationships`, `relationshipPairs`, `directedEdges`, `mutation` | Fails before mutation on gate or budget violations |
| `wiki plan --json` (exp.) | `out`, `plan` (`format: "mdgraph-wiki-plan"`, `formatVersion: 2`, `wikiDir`, `graphHash`, `sourceHash`, `pages`, `suggestions`, `gaps`) | Reads v1 plans seamlessly |
| `wiki brief --json` (exp.) | `format: "mdgraph-wiki-page-brief"`, `formatVersion: 1`, `page`, `maxChars`, `usedChars`, `sourceDocuments`, `supplementaryDocuments`, `sourceInspections`, `evidenceGaps`, `dependencyEvidence`, `contextItems`, `knowledgeCards`, `writingRequirements`, `suggestedNextQueries` | Budget covers packed context + serialized cards |
| `wiki status --json` (exp.) | `format: "mdgraph-wiki-status"`, `formatVersion: 1`, `wikiDir`, `pages` (`current \| needs_update \| missing \| orphaned`, `changes`, `selectionChanges`, `evidenceState`), `summary` | Read-only |
| `wiki verify --json` (exp.) | `format: "mdgraph-wiki-verification"`, `formatVersion: 1`, `valid`, `scope: "maintenance-and-evidence"`, `contentReview: "not-evaluated"`, `errors`, `warnings`, `status` | Non-zero exit if `valid: false` |
| `eval --json` | `querySet`, `limit`, `ranking`, `generatedAt`, `summary`, `cases` | Includes legacy index metrics + returned-evidence metrics |
| `diff --json` | `mode: "base_ref"`, `base`, `head`, `summary`, `documents`, `impact` | Temporary base index cleaned up automatically |
| `report --json` | `projectRoot`, `generatedAt`, `mdgraphVersion`, `indexed`, `schema`, `counts`, `storage`, `source`, `doctor`, `eval`, `bundle`, `diff`, `benchmark`, `trend` | No hidden report history persisted |
| `bundle create/verify --json` | `bundleDir`, `manifestPath`/`manifest`, `valid`, `errors`, `counts`, `freshness` | `private` profile only; non-zero exit if invalid |
| `export graphjson --json` | `format: "mdgraph-graphjson"`, `formatVersion: 1`, `schemaVersion`, `mdgraphVersion`, `exportProfile: "structural"`, `graphHash`, `sourceHash`, `counts`, `exportedCounts`, `nodes`, `edges` | `counts.edges` may exceed `exportedCounts.edges` (chunk edges omitted) |
| `import graphjson --verify --json` | `valid`, `errors`, `warnings`, `format`, `formatVersion`, `schemaVersion`, `graphHash`, `counts`, `exportedCounts` | Non-zero exit if invalid |
| `export docs-site --json` | `format: "mdgraph-docsite-index"`, `formatVersion: 1`, `sourceFormat`, `graphHash`, `documents` | Adapter JSON only |
| `export source-bridge --json` | `format: "mdgraph-source-bridge"`, `formatVersion: 1`, `provider`, `status` (`ready \| unsupported`), `reason`, `sourceRefs`, `matched`, `unmatched` | Read-only artifact matching |

---

## Stability Labels & `1.0` Compatibility Baseline

MDGraph governs public surfaces under its frozen `1.0.0` baseline:

- **`stable` / `stable-additive`**: Core CLI command names, required arguments/JSON fields, the five MCP tools, config defaults, and schema gate rules remain backwards-compatible; optional fields and flags may be added safely.
- **`experimental`**: Usable and tested, but not covered by cross-major freeze promises (`query`, `relationships derive`, `wiki`, `semantic status`, `card`, CI `bundle`/`report`/`diff`/`source-bridge`, `src/index.ts` helper exports, and MCP human prose wording).
- **`reserved`**: `SAME_AS` and `CONTRADICTS` edge kinds.
- **`internal`**: SQLite `rowid`, FTS shadow tables, vector blob layout, and private bundle DB internals.

### Contract Ledger

| Surface | Status | Summary |
|---|---|---|
| Core CLI commands, `--path`, `--json` | `stable` / `stable-additive` | `init`, `index`, `status`, `search`, `context`, `node`, `trace`, `eval`, `export`, `import graphjson --verify`, `diff`, `report`, `serve --mcp`, `watch`, `doctor`, `usage` |
| Five-tool MCP surface & schemas | `stable` | Fixed names/order, `additionalProperties: false`; `freshness`, `semanticDiagnostic`, `watchHealth`, `preferType`, `packingStrategy`, and traversal options are `stable-additive` |
| `.mdgraph/config.json` & artifact rules | `stable` | Defaults & safety bounds frozen; unknown keys ignored; new fields carry defaults |
| Public graph records & base edges | `stable` | `src/types.ts` record types; `RELATED_TO` is `experimental` |
| `GraphJSON v1` & `DoctorWarning` | `stable` | `formatVersion: 1` contract and `{ code, severity, message, evidence, affectedNodes, remediation }` |
| SQLite `schema_version` gate | `stable` | Currently `1`; refuses future schema versions |
| `query`, `relationships derive`, `wiki`, `card` | `experimental` | Post-1.0 additions that do not alter default search ranking, schema v1, or the five MCP tools |
| `src/index.ts` JS/TS exports | `experimental` | ESM entry and `.d.ts` shipped; helper signatures may evolve |

### Compatibility & Exit Rules

- Non-zero exits are part of the contract for failed verification (`wiki verify`, `bundle verify`, `import graphjson --verify`), strict/severity `doctor` gates, and invalid CLI arguments.
- Numeric config values are validated at load time and JSON artifacts enforce a pre-read file byte limit (50 MiB) alongside schema validation.
