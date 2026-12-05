# MDGraph Output Contracts

This document records the stable top-level JSON shapes for the current CLI surface. Nested record fields follow the public TypeScript model in `src/types.ts` unless noted otherwise. Stability labels, compatibility rules, and 1.0 readiness criteria are tracked in [Public_Contracts.md](Public_Contracts.md).

## `index --json`

`mdgraph index --json` returns an object with:

- `files`, `changed`, `deleted`, `unchanged`, `skipped`: numeric indexing counters.
- `skippedFiles`: skipped Markdown files with project-relative `path` and `reason` when a file cannot be parsed inside resource budgets.
- `mode`: `full` or `incremental`.
- `counts`: graph counts with `documents`, `sections`, `entities`, `sourceRefs`, `edges`, `chunks`, and `vectors`.

## `status --json`

`mdgraph status --json` returns graph counts directly:

- `documents`, `sections`, `entities`, `sourceRefs`, `edges`, `chunks`, `vectors`.

If no index exists, it returns:

- `indexed: false`, `projectRoot`, `database`.

`mdgraph status --freshness --json` keeps the default status shape additive by returning:

- `counts`: the same graph counts as `status --json`.
- `freshness`: lightweight freshness diagnostics with `state` (`fresh`, `stale`, or `unknown`), `recommendation`, optional `lastIndexedAt`, optional `checkedAt`, and optional `issues` entries with `path` and reason (`added`, `modified`, or `deleted`).
`mdgraph status --storage --json` returns:

- `counts`: the same graph counts as `status --json`.
- `storage.database`: `pageSize`, `pageCount`, `freelistCount`, `estimatedBytes`, `journalMode`, and `walCheckpoint`.
- `storage.objects`: `dbstatAvailable` plus table/index/FTS shadow object entries.
- `storage.pathGroups`: document and chunk content contribution grouped by top-level path.
- `storage.edgeKinds`: edge count and average score data by edge kind.
- `storage.highDegreeNodes`: highest non-containment graph degree nodes.
- `storage.vectors`: `total`, compact storage `format`, and provider/model/dimension breakdown.

When `--storage` and `--freshness` are combined, the JSON object includes `counts`, `storage`, and `freshness`.

## `usage --json`

`mdgraph usage --json` returns an agent-friendly workflow guide:

- `projectRoot`: resolved project root used in examples.
- `commonOptions`: CLI options that are broadly useful to agents and scripts.
- `workflows`: named workflow entries with `name`, `purpose`, `commands`, and optional `notes`.

The text form prints the same workflow groups for humans. `usage` does not read or write the graph index.
## `search --json`

`mdgraph search <query> --json` returns an array of search results. Each result has:

- `document`: graph document record.
- `section`: optional graph section record.
- `score`: numeric ranking score.
- `reason`: explanation for why the result matched.
- `content`: selected chunk or section content.
- `matchedEntities`: graph entity records that contributed to the match.
- `semantic`: optional semantic match metadata with `source`, `provider`, `model`, and `confidence`.

`mdgraph search <query> --explain --json` returns:

- `query`, `limit`, `queryMode`, `entityCandidates`, `ftsQuery`, `semanticEnabled`, and `semanticActive`.
- `ranking`: `fusion`, `fusionK`, `channels`, and `optionalReranker`.
- `semanticDiagnostic`: optional provider fallback details with `code`, `provider`, `message`, and `degraded: true`.
- `matchedEntities`: entity names, kinds, and document frequencies used by ranking diagnostics.
- `results`: the same search result records returned by `search --json`.

When semantic retrieval is requested but cannot run, `search` still returns FTS5/entity/graph results. The CLI writes the fallback diagnostic to stderr so the non-explain `search --json` array remains compatible.

## `context --json`

`mdgraph context <query> --json` returns:

- `query`: original query text.
- `maxChars`: configured context budget.
- `usedChars`: the sum of packed `content` and optional `cardSummary` lengths, measured in JavaScript UTF-16 code units.
- `packing`: additive packing metadata with `strategy`; opt-in MMR also reports `similarity`, `mmrLambda`, and optional `redundancySkippedItems`.
- `semanticDiagnostic`: optional provider fallback details; absent when semantic retrieval was not requested or completed normally.
- `items`: context items with `nodeId`, `documentId`, optional `sectionId`, optional `anchor`, `path`, `title`, optional `heading`, optional `lines`, `reason`, `matchedEntities`, optional `edgePath`, optional `sourceRefs`, optional `riskNotes`, optional `cardSummary`, optional `truncated`, and `content`.

When a document type preference selects the first direct hit, its `reason` keeps the retrieval evidence and appends `preferred document type: <type>`.

`truncated: true` identifies a partial section. Its `lines` cover the returned excerpt; the retained section identity and anchor resolve the complete source. Known-file evidence shares the same `maxChars` budget with ordinary search and graph evidence. The budget excludes JSON keys, reasons, paths, other metadata, and text-format headings; it is not a token budget or a limit on the serialized MCP response.

`cardSummary` is an experimental deterministic Knowledge Card summary. It is added only to the highest-ranked packed items when the original document content leaves spare budget; it is omitted if the complete summary does not fit, preserving original content and recovery fields.

`riskNotes` can include lifecycle/trust cautions and deterministic content-risk notes such as prompt-injection text, active HTML/data URIs, or hidden Unicode format characters.

`nodeId`, `documentId`, `sectionId`, `anchor`, and `lines` are recovery fields for moving from a packed context item to `node`, `trace`, or raw Markdown. `edgePath` is present when graph expansion contributes the item; each step includes `fromId`, `fromLabel`, `edgeFromId`, `edgeToId`, `edgeKind`, `toId`, `toLabel`, `traversalDirection`, `confidence`, and `provenance`.

`mdgraph context <query> --debug --json` keeps the same fields and adds `debug` with:

- `seedNodes`, `visitedNodes`, and `expandedEdges`.
- `skippedVisitedNodes`, `skippedByNodeLimit`, and `skippedByDepth`.
- `candidateCount`, `directCandidates`, and `expandedCandidates`.
- `packingStrategy`, optional `packingSimilarity`, optional `mmrLambda`, optional per-item `packingSelections`, `packedItems`, `packedUniqueDocuments`, and `packingDiversityRatio`. Each MMR selection reports `nodeId`, `path`, `queryRelevance`, `redundancyPenalty`, `mmrScore`, and `similaritySource`.
- `budgetTruncatedItems`, `budgetSkippedItems`, and optional `redundancySkippedItems`.

The compatibility default is `mmr-style-document-round-robin`. `--packing mmr` is opt-in and may be tuned with `--mmr-lambda <0..1>`; missing stored vectors fall back to deterministic lexical Jaccard similarity.

## `query --json` (experimental)

`mdgraph query <expression> --json` returns:

- `query`: original structured expression.
- `ast`: validated expression tree plus `orderBy` and `limit`.
- `execution`: `strategy` (`parameterized-sql` or `parameterized-hybrid-doctor`), ordered `stages`, `parameterCount`, and `doctorHealthEvaluated`.
- `total`, `returned`, and `truncated`: match and limit diagnostics.
- `items`: entries with `document`, `reason`, `predicateFields`, and execution `provenance`.

`document` follows `GraphDocument`, including optional `updatedAt`, which is the source Markdown mtime captured during indexing. Health predicates fail when the index is stale. This output is experimental and may evolve without changing the stable `search` contract.

## `relationships derive --json` (experimental)

`mdgraph relationships derive --json` returns:

- `algorithmVersion`, `generatedAt`, `provider`, `model`, and `dimensions`.
- `options`: effective `threshold`, `maxNeighbors`, `minEvidence`, and `dryRun`.
- `qualityGate`: gate ID, `passed`, and named runtime checks.
- `corpus`: document/chunk/vector coverage, sampling, pair-evaluation, and vector-comparison diagnostics.
- `relationships`: canonical document pairs with confidence and independent chunk/section evidence.
- `relationshipPairs` and `directedEdges`.
- `mutation`: `dryRun`, `removed`, and `inserted` counts.

The command fails before mutation for stale indexes, lexical-hash providers, incomplete current-profile vector coverage, unsafe options, or exceeded computation budgets. A successful non-dry run atomically replaces `RELATED_TO/embedding_similarity` edges. This output is experimental and does not change stable index, search, GraphJSON, or MCP contracts.

## Experimental `wiki` workflow

`mdgraph wiki plan --out <file> --json` writes a deterministic plan and returns `out` plus `plan`. The plan contains:

- `format: "mdgraph-wiki-plan"`, `formatVersion: 2`, `wikiDir`, `graphHash`, and `sourceHash`.
- `pages`: stable page records with `id`, `title`, safe Wiki-relative `path`, optional `parentId`, `purpose`, `audience`, `outline`, `documentIds`, project-relative `sourceRefs`, `evidenceQueries`, and page-local `evidenceHash`.

`mdgraph wiki brief <page-id> --plan <file> --json` returns:

- `format: "mdgraph-wiki-page-brief"`, `formatVersion: 1`, and the selected `page`.
- `maxChars` and `usedChars`, where the used budget covers `contextItems` content/Card summaries and serialized `knowledgeCards`.
- `sourceDocuments` with authoritative document IDs, paths, titles, lifecycle/type/trust metadata; plus `contextItems`, `knowledgeCards`, `writingRequirements`, and `suggestedNextQueries`.

`mdgraph wiki status <wiki-dir> --plan <file> --json` is read-only and returns:

- `format: "mdgraph-wiki-status"`, `formatVersion: 1`, `wikiDir`, and current/stale plan hashes.
- `pages` with `current | needs_update | missing | orphaned`; every non-current page includes `reason` and an executable or review-oriented `recovery` action.
- `summary` counts for all four states.

`mdgraph wiki verify <wiki-dir> --plan <file> --json` is read-only and returns `format: "mdgraph-wiki-verification"`, `formatVersion: 1`, `valid`, structured `errors`, `warnings`, and the same `status`. Issues include stable `code`, page/path evidence when available, and `recovery`. Invalid verification exits non-zero.

Plan and brief output is deterministic for the same graph and source state. Status and verification never overwrite Wiki prose, do not judge prose quality, and do not require embeddings or a generation provider.

## `node --json`

`mdgraph node <query> --json` returns the resolved node record when found:

- `id`, `label`, `kind`, `data`, and optional experimental `card` for document, section, entity, and source-ref nodes.

Supply any of `--direction in|out`, `--depth N`, or `--limit N` to include a `traversal` object in the resolved node. The MCP `mdgraph_node` tool accepts `direction`, `depth`, and `limit` and returns the same object under `structuredContent.node.traversal`. Traversal defaults to incoming relationships, one hop, and 50 paths. Depth and limit are positive integers.

`traversal.paths` is breadth-first. Each path contains ordered `steps` with the stored edge ID, kind, provenance, confidence and original endpoints (`edgeFromId`, `edgeToId`). The fields `fromId`, `toId`, `fromLabel`, `toLabel` and `traversalDirection` describe the actual walk. Document labels are paths and section labels include their anchors. A document includes relationships attached to its headings. An explicit starting anchor selects only that section's edges. A reached section retains its exact endpoint in the evidence and its document supplies the next hop. Section containment is structural and does not consume a hop.

A `LINKS_TO` edge between two headings in the same document counts as a hop. If a step starts at another heading or at the document node instead of the preceding endpoint, `viaDocument` gives the document ID and path used to continue. This also applies when the first edge starts in a heading of the requested document. The text view prints this transition before the edge.

Distinct edges into the same document retain their evidence. Each document expands once from its first shortest path, and paths skip returns to ancestor documents or nodes. When another eligible path exceeds the result limit, `truncated` is true. Increase `limit` to retrieve more paths within the requested depth. Each returned path carries its full chain of evidence. On deep graphs, choose both `depth` and `limit` to control response size.

`card` is a deterministic, non-persisted query projection with `nodeId`, `kind`, `label`, `summary`, `definitions`, `sourceRefs`, `relatedDocuments`, `evidence`, and optional omission counts in `truncated`. Arrays are stably ordered and retain node IDs, paths, edge kinds, provenance, confidence, anchors, or line ranges where applicable. Chunk nodes retain their existing shape without a card.

When a document query matches multiple documents, `error: "ambiguous_document"` includes `query` and a `candidates` array. Each candidate provides `kind`, `id`, `documentPath`, and `title`. Retry with the exact path, including the extension and any requested anchor. An ambiguous trace endpoint returns `found: false` with candidate paths in `message`.

When a section query is ambiguous, it returns:

- `error: "ambiguous_section"`, `query`, `candidates`.

When no node is found, it returns:

- `error: "not_found"`, `query`.

## `trace --json`

`mdgraph trace <from> <to> --json` returns:

- `from`, `to`, `found`, `steps`, optional `message`.
- Each step includes `fromId`, `fromLabel`, `edgeFromId`, `edgeToId`, `edgeKind`, `toId`, `toLabel`, `traversalDirection`, `confidence`, and `provenance`.

## `eval --json`

`mdgraph eval --json` runs the built-in alpha retrieval evaluation cases against an indexed project and returns:

- `querySet`: `alpha` by default or `cjk` when `--query-set cjk` is provided.
- `limit`: search result limit used per case.
- `ranking`: query mode, RRF search fusion, context packing strategy, optional reranker status, semantic-active case count, search channels, ranking reason coverage, average context diversity, and optional deduplicated `semanticDiagnostics`.
- `generatedAt`: ISO timestamp for the evaluation run.
- `summary`: `cases`, `passed`, `failed`, `averageTopKDocumentRecall`, `averageExpectedSectionRecall`, `averageContextPrecision`, `averageContextDiversity`, `averageLatencyMs`, and `averageReturnedChars`.
- `cases`: per-case results with `id`, `query`, `passed`, `expected`, `observed`, and `metrics`.

Per-case `expected` includes expected documents, sections, entities, edge kinds, and source refs. Per-case `observed` includes ranked search document paths, context item paths/headings/reasons, matched entities, resolved entities, resolved source refs, observed edge kinds, optional trace results, and ranking diagnostics with an optional `semanticDiagnostic`. Per-case `metrics` includes top-K document recall, expected-section recall, context precision, entity recall, source-ref recall, edge-kind coverage, trace success, latency, returned characters, budget fit, fanout, reason coverage, ranking reason coverage, and context diversity.

`mdgraph eval --path <project> --json` evaluates an explicit local project path. It does not add MCP tools and does not index automatically; run `mdgraph index` first for the target project. `mdgraph eval --query-set cjk --path <project> --json` uses repository-owned Chinese/Japanese expected records to measure CJK retrieval quality with the lightweight CJK n-gram preprocessing baseline. `mdgraph eval --query-mode semantic --json` requests optional semantic search and reports whether the configured semantic provider was active.

## `export graphjson --json`

`mdgraph export graphjson --json` returns a deterministic structural interoperability export:

- `format: "mdgraph-graphjson"` and `formatVersion: 1`.
- `schemaVersion`, `mdgraphVersion`, `exportProfile: "structural"`, `graphHash`, and `sourceHash`.
- `counts`: the full repository counts returned by `status --json`.
- `exportedCounts`: exported document, section, entity, source-ref, node, and edge counts.
- `nodes`: document, section, entity, and source-ref nodes.
- `edges`: structural edges whose endpoints are included in `nodes`.

The structural profile excludes chunks, chunk content, section content, vectors, SQLite rowids, SQLite database paths, and the absolute project root. `counts.edges` can be larger than `exportedCounts.edges` because chunk endpoint edges are omitted.

## `import graphjson --verify --json`

`mdgraph import graphjson graph.json --verify --json` verifies a GraphJSON file without writing `.mdgraph/graph.db` and returns:

- `valid`: boolean result.
- `errors`: structured validation errors with `code`, `message`, optional `evidence`, and `remediation`.
- `warnings`: non-fatal compatibility notes.
- `format`, `formatVersion`, `schemaVersion`, `graphHash`, `counts`, and `exportedCounts` when readable.

The command exits non-zero when `valid` is `false`. GraphJSON merge import is not supported. Oversized or deeply nested GraphJSON files are rejected before verification.

## `export mermaid trace --json`

`mdgraph export mermaid trace <from> <to> --json` returns:

- `format: "mdgraph-mermaid"` and `formatVersion: 1`.
- `diagramType: "trace"`.
- `found`: whether the graph trace was found.
- `diagram`: Mermaid flowchart text.
- `trace`: the same trace result shape returned by `trace --json`.

Without `--json`, the command prints only Mermaid text. The diagram renders existing graph trace facts; it does not generate an LLM summary.

## `export docs-site --json`

`mdgraph export docs-site --json` returns:

- `format: "mdgraph-docsite-index"` and `formatVersion: 1`.
- `sourceFormat: "mdgraph-graphjson"` and `graphHash`.
- `documents`: per-document path, title, status, document type, trust tier, defined entities, source refs, outbound links, and inbound links.

`mdgraph export markdown-index` prints a WikiLink-based Markdown view over the same graph facts.

## `export source-bridge --json`

`mdgraph export source-bridge --provider json --artifact source-bridge.json --json` returns a read-only source bridge report:

- `format: "mdgraph-source-bridge"` and `formatVersion: 1`.
- `provider: "json"`.
- `status`: `ready` or `unsupported`.
- `reason`: unsupported/skipped reason when available.
- `sourceRefs`, `matched`, and `unmatched`.

The bridge reads only an explicit MDGraph JSON artifact with a `files` array containing project-relative paths and optional symbol summaries. It rejects oversized or deeply nested JSON before matching, does not create graph edges, and does not affect indexing, search, context, or MCP tools.

## `bundle create --json`

`mdgraph bundle create --profile private --json` creates a private directory artifact under `.mdgraph/bundles/private/` and returns:

- `bundleDir`: absolute path to the created bundle directory.
- `manifestPath`: absolute path to `manifest.json`.
- `manifest`: bundle manifest with `format`, `formatVersion`, `schemaVersion`, `mdgraphVersion`, `createdAt`, `visibility`, `sourceHash`, `configHash`, `provenance`, `counts`, `documents`, and optional `reports`.

The private bundle contains `manifest.json`, `graph.db`, `config.json`, and a `reports/status-storage.json` snapshot. `sourceHash` is derived from canonical config plus sorted document path/hash records; it does not include Markdown body content or the absolute project root. Public or sanitized bundle profiles are not supported.

## `bundle verify --json`

`mdgraph bundle verify <dir> --json` returns:

- `bundleDir`: absolute path to the checked bundle directory.
- `valid`: boolean result.
- `errors`: validation failures.
- `manifest`: parsed manifest when readable.
- `counts`: graph counts read from bundled `graph.db` when available.
- `schemaVersion`, `sourceHash`, and `configHash`: recomputed bundled values when available.
- `freshness`: `state` (`fresh`, `stale`, or `unknown`) plus `reason`, comparing the bundle source hash to the current workspace when possible.

The command exits non-zero when `valid` is `false`.

## `report --json`

`mdgraph report --json` returns a CI-friendly graph workflow report:

- `projectRoot`, `generatedAt`, `mdgraphVersion`, and `indexed`.
- `schema`: schema metadata with `schemaVersion`, `createdByVersion`, `updatedAt`, and `baseline` when indexed.
- `counts`, `storage`, and `source`: graph counts, storage diagnostics, and source/config/document hashes when indexed.
- `doctor`: doctor summary, warning counts, and top warning codes when indexed.
- `eval`: evaluation query set, summary, and ranking metadata when `--eval` is supplied.
- `bundle`: bundle verification result when `--bundle <dir>` is supplied.
- `diff`: graph diff result when `--base <ref>` is supplied.
- `benchmark`: paired benchmark result when `--benchmark <file>` is supplied.
- `trend`: `first_run`, `previous_report_loaded`, or `previous_report_missing`. Trend state only reflects an explicit `--previous-report <file>` input; MDGraph does not write hidden report history.

## `report --benchmark <file> --json`

`mdgraph report --benchmark benchmark-runs.json --json` reads structured agent run records and embeds a `benchmark` object in the report. The input must be either a JSON array of run records or an object with a `runs` array. MDGraph does not parse full transcripts, call models, or run an agent.

Each `AgentRunRecord` includes `id`, `questionId`, `question`, `mode` (`with_mdgraph` or `without_mdgraph`), timestamps, `toolCalls`, `directFileReads`, `textSearches`, `mdgraphCalls`, `finalCitations`, `rawFileFallback`, optional `tokenEstimate`, optional `characterBudget`, and `latencyMs`.

The embedded `benchmark` object returns:

- `format: "mdgraph-benchmark"` and `formatVersion: 1`.
- `records`: number of parsed run records.
- `summary`: question count, complete pair count, skipped pair count, and aggregate deltas. Deltas are `with_mdgraph - without_mdgraph`.
- `pairs`: one entry per complete pair, each with `withMdgraph`, `withoutMdgraph`, and `delta` metrics for file reads, text searches, tool calls, MDGraph calls, character/token budgets, latency, raw-file fallback, and citation correctness.
- `skipped`: incomplete, duplicate, or question-text-mismatched pairs. Exactly one `with_mdgraph` and one `without_mdgraph` record are required for a complete pair.

Citation correctness is automatic when `questionId` matches a built-in evaluation case: cited paths are compared with expected document/section paths. For non-evaluation questions, citations use explicit `correct: true`, `correct: false`, or `correct: "unknown"` markers from the run record. `unknown` citations are counted separately and excluded from correctness percentages.

## `diff --json`

`mdgraph diff --base <ref> --json` compares the current indexed graph to an isolated temporary index built from a Git base revision and returns:

- `mode`: currently `base_ref`.
- `base`: requested `ref`, resolved Git `revision`, and base `sourceHash`.
- `head`: current graph `sourceHash`.
- `summary`: `documentsAdded`, `documentsModified`, `documentsDeleted`, `documentsRenamed`, `sectionsChanged`, `sourceRefsChanged`, `edgesChanged`, and `warningDelta`.
- `documents`: changed Markdown document entries with `path`, optional `previousPath`, `change`, `hashChanged`, optional `statusChanged`, `sectionDelta`, `sourceRefDelta`, and optional `warningCodes`.
- `impact`: `changedSourceRefs`, `affectedDocs`, and concise `prSummary` lines.

Diff only compares Markdown graph records, source refs, and doctor warning codes. It does not parse source ASTs or infer runtime code impact. The base index is created in a temporary directory and does not replace the current `.mdgraph/graph.db`.

## `semantic status --json`

`mdgraph semantic status --json` returns:

- `projectRoot`.
- `state`: `disabled`, `not_indexed`, `ready`, `unsupported_provider`, or `needs_reindex`.
- `enabled`, `provider`, `model`, `dimensions`, and `providerSupported` for the configured embedding provider.
- `capability`: `lexical-hash`, `semantic-model`, or `unknown`; `runtimeStatus`: `available`, `unavailable`, `model_missing`, `unchecked`, or `disabled`; optional `runtimeReason` when a runtime check fails.
- `indexed`, `chunks`, `vectors`, `vectorStorageFormat`, and `indexedProviders`.
- `guidance`: actionable next steps such as running `mdgraph index --semantic`, re-embedding after provider changes, or falling back to FTS5 and graph search for unsupported providers.

## `doctor --json`

`mdgraph doctor --json` returns:

- `projectRoot`.
- `scope`: `mode`, `baseRef`, `changedPaths`, `deletedPaths`, `renamedPaths`, `untrackedPaths`, and `globalHealthIncluded`.
- `summary`: `documents`, `orphanDocs`, `deadLinks`, `staleSourceRefs`, `missingDefinitions`, `weaklyLinkedDocs`, `possibleContradictions`, `contentRisks`, and `staleIndex`.
- `staleIndex`: `stale`, `recommendation`, and `issues`.
- Issue arrays: `orphanDocs`, `deadLinks`, `staleSourceRefs`, `missingDefinitions`, `weaklyLinkedDocs`, `possibleContradictions`, `contentRisks`, and `frontmatterDiagnostics`.
- `warnings`: typed, action-oriented doctor warnings. Each warning includes `code`, `severity`, `message`, `evidence`, `affectedNodes`, and `remediation`.
- `health`: `graph` and `storage` summaries. Graph health includes `mostConnectedDocs`, `weaklyLinkedDocs`, `duplicateDefinitions`, `missingDefinitions`, and `missingDecisionLinks`. Storage health includes database size, path groups, FTS shadow sizing, high-degree nodes, vector counts, and storage warnings.

Duplicate identities and ambiguous references add positive counts in `summary.duplicateDocumentIdentities` and `summary.ambiguousReferences` when present. Warning evidence lists the conflicting paths (`document.duplicate_identity`) or the source and candidate paths (`link.ambiguous`). If a candidate comes from its last successful parse, `retainedCandidatePaths` identifies it.

Initial warning codes cover the existing doctor checks, front matter diagnostics, lifecycle governance, graph health, storage health, parse failures, and conservative convention linting: `index.stale`, `link.dead`, `source_ref.missing`, `definition.missing`, `definition.duplicate`, `content.risk`, `document.orphan`, `document.deleted`, `document.weakly_linked`, `document.deprecated_referenced`, `document.superseded_referenced`, `document.parse_failed`, `graph.missing_decision_link`, `storage.generated_path_indexed`, `storage.database_oversized`, `storage.fts_shadow_large`, `storage.high_degree_node`, `storage.vector_anomaly`, `front_matter.invalid_yaml`, `front_matter.not_mapping`, `front_matter.unclosed`, `front_matter.invalid_field`, `tag.invalid_format`, and `link.non_posix_path`.

`mdgraph doctor --strict` keeps the same output shape and exits with a non-zero status when any summary issue count other than `documents` is greater than zero. `mdgraph doctor --fail-on <severity>` adds a typed warning gate without changing `--strict`, and `--changed` / `--since <ref>` return scoped reports with explicit scope metadata. Scoped reports include scoped Markdown paths plus directly related one-hop graph documents; deleted Markdown paths are preserved in scope metadata and reported with `document.deleted` after the index is fresh. Global storage summaries may still be present for observability, but storage warnings are omitted when `globalHealthIncluded` is `false`.

## Evaluation evidence additions

Evaluation cases add `retrievalEvidencePassed`; `metrics` add `retrievedEntityRecall`, `retrievedSourceRefRecall`, `retrievedEdgeKindCoverage`, and `contextIrrelevantRatio`. `observed` adds the corresponding returned-entity, returned-source-ref, and returned-edge-kind arrays. These report this query's exposed evidence. Legacy coverage metrics and `passed` retain their existing meaning. See [Evaluation Questions](Evaluation_Questions.md).

## Knowledge Card ownership and Wiki maintenance

Card references add optional `association` (`direct | inherited | related`), `originNodeId`, and `viaNodeId`. Optional `nextReads` contains paths, graph identity, reading reasons, and ownership. These fields count toward the full 4,000-character default Card JSON budget.

New Wiki plans use formatVersion 2 and record `wikiDir`, dependency snapshots, source/page suggestions, and evidence gaps. Version 1 plans remain readable; upgrading through `wiki plan --from` requires `--wiki-dir` and a separate `--out` file. Page suggestions are complete page records; source suggestions contain `pageId`, `documentIds`, and `sourceRefs`.

Brief, status, and verification retain formatVersion 1 with additive fields. Brief adds `supplementaryDocuments`, `sourceInspections`, `evidenceGaps`, and `dependencyEvidence`. Status pages add `changes`, `selectionChanges`, and `evidenceState`. Verify adds `scope: "maintenance-and-evidence"` and `contentReview: "not-evaluated"`; `valid` does not certify prose accuracy.
