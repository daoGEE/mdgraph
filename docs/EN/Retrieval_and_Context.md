---
title: Retrieval and Context
type: guide
status: active
source_refs:
  - src/query/search.ts
  - src/query/context-builder.ts
  - src/extraction/entity-extractor.ts
  - src/semantic/provider.ts
  - src/semantic/ollama-provider.ts
---

# Retrieval and Context

MDGraph combines deterministic full-text, entity, and graph retrieval by default. A real embedding provider and true Maximal Marginal Relevance (MMR) context packing are available as explicit options; neither is required to index or query a project.

## Search Channels

`search` combines and deduplicates three explainable channels:

- FTS5 chunk matches, with lightweight CJK n-gram augmentation for continuous Chinese, Japanese, and Korean text.
- Exact technical-entity matches.
- Optional embedding-vector matches when a supported provider is enabled, indexed, and requested.

Reciprocal rank fusion (RRF) combines the active channels. Search results retain reasons, matched entities, and optional semantic provider/model metadata. Context graph expansion also reports edge provenance. Semantic results are an additional signal; they do not replace the deterministic channels. Graph neighbors are added during context building after search.

FTS queries deduplicate terms and distribute at most 48 tokens across the beginning and end of query groups. Latin identifiers, complete numeric versions, and dates retain their own groups; CJK two- and three-character grams share the allocation. Retrieval takes a bounded candidate pool independently of the requested result limit, then ranks FTS candidates by query-group coverage with BM25 as a tie-breaker before RRF. Coverage measures the fraction of each group's tokens present in the source text.

For queries with a group containing more than 12 grams, the candidate pool also grows with the indexed document count up to 128; smaller indexes retain the existing limit-based pool. Coverage is divided by `sqrt(max(300, section characters) / 300)` and the FTS base score omits raw BM25. Short keyword queries retain the BM25 contribution to the base score. Entity/semantic fusion and document trust/lifecycle adjustments also contribute to final result order. This remains lexical matching, not synonym understanding.

## Semantic Providers

Embedding support is provider-based. The default configuration keeps embeddings disabled.

| Provider | Capability | Intended use |
|---|---|---|
| `local-hash` | `lexical-hash` | Compatibility and deterministic lexical projection. It is not a language-model embedding and should not be treated as synonym understanding. |
| `ollama` | `semantic-model` | Opt-in local semantic retrieval through a separately running Ollama service and embedding model. |

Example Ollama configuration:

```json
{
  "embedding": {
    "enabled": true,
    "provider": "ollama",
    "model": "nomic-embed-text",
    "dimensions": 768,
    "endpoint": "http://127.0.0.1:11434",
    "timeoutMs": 30000,
    "batchSize": 16
  }
}
```

Build a complete provider-backed index before semantic queries:

```bash
mdgraph index --full --semantic --path /path/to/project
mdgraph semantic status --path /path/to/project
mdgraph search --semantic --path /path/to/project "authentication login"
```

Provider identity, model, dimensions, and vector coverage are stored with the index. Changing that profile requires a full semantic reindex. Embedding finishes before a repository write begins, so provider failure cannot commit partial graph or vector coverage.

At query time, an unavailable provider, timeout, invalid response, missing model, or incomplete vector profile falls back to FTS5/entity/graph retrieval. CLI and MCP outputs include an additive `semanticDiagnostic`; a usable lexical result is not converted into an error.

## Deterministic Entity Extraction

Entity extraction is source-aware and favors precision. It is an interpretable heuristic, not general-purpose named-entity recognition and not a programming-language AST.

| Source | Inferred technical signals |
|---|---|
| Front matter and `Defines` / `定义` sections | Explicit definitions, including names otherwise suppressed by the stop list. |
| Technical headings | API routes, Latin symbols, shaped configuration keys, and empty-call function forms. |
| Ordinary prose | API routes, error codes, shaped uppercase or dotted configuration keys, and segmented CJK configuration keys. |
| Standalone inline code | Structured signals plus a complete Latin or CJK symbol value. |
| Fenced code | Structured signals, empty-call functions, declaration names, and bounded type-reference contexts. |
| Markdown and WikiLinks | Structured link signals; WikiLink labels must look like a complete entity. |

Broad PascalCase scanning is intentionally absent from prose and code blocks. This avoids promoting words such as “The”, “When”, and “Note” to graph nodes. `entities.stopEntities` suppresses every inferred reference kind; author-declared definitions remain authoritative.

Unicode-aware rules recognize CJK API paths such as `POST /接口/登录`, segmented keys such as `登录.认证.重试`, and empty-call identifiers such as `验证登录()` or `認証を確認()`. Route boundaries prevent a file path such as `src/auth/session.ts` from also emitting the truncated route `/auth/session.ts`. Bare CJK prose is not inferred as an entity without explicit structural evidence.

## Context Packing

`context` starts from ranked search sections, performs bounded graph expansion through non-containment edges, and packs selected sections under a character budget.

The default retains the selector `mmr-style-document-round-robin`. Known-file evidence is introduced across documents first; other direct search hits keep their relevance order, followed by document-round-robin graph expansion. This prevents a highly ranked section from being delayed behind many lower-ranked documents. It remains deterministic and does not calculate pairwise relevance and redundancy.

Use `mdgraph context "session recovery" --prefer-type runbook` when investigating an operational issue. MCP and library callers pass `preferType: "runbook"`. Both packing strategies place the highest-ranked directly matched section of that type in the first direct-hit position after known files. Other document types and graph evidence remain eligible. With MMR, later selections account for the preferred section when measuring redundancy. If no direct hit matches the requested type, the ordinary ranking applies.

MCP `knownFiles` and library options accept document paths, explicit `path#anchor` sections, and indexed source references. A short document contributes its complete sections when they fit its initial budget share. A longer document contributes up to four file-scoped FTS sections in BM25 order plus its overview. SQL applies the document restriction before the candidate limit. Source references use the same document selection through their existing graph edges; an explicit section keeps its identity.

Known documents share the character budget according to their actual candidate sizes: short documents release unused capacity to longer documents. For queries with a group containing more than 12 grams, direct candidates share the remaining budget by actual text length before graph expansion. Short keyword queries use an initial per-section share based on at most six direct candidates.

A partial section starts at a query-relevant paragraph, includes `truncated: true`, and reports the excerpt's actual line range. Use the retained path, section identity, or anchor to locate the complete source for a targeted Markdown read. Original content and optional card summaries together remain bounded by `maxChars`.

True MMR is opt-in:

```bash
mdgraph context --packing mmr --mmr-lambda 0.65 --debug --json \
  --path /path/to/project "session recovery"
```

MCP callers select the same behavior with `packingStrategy: "mmr"`; CLI and library callers may also provide `mmrLambda`. Within the known-file, direct-search, and graph-expansion priority tiers, MMR maximizes:

```text
lambda * queryRelevance - (1 - lambda) * maximumSimilarityToSelected
```

Candidate similarity uses stored vectors for the configured provider/model when both chunks have them. Otherwise it uses deterministic Unicode-token Jaccard similarity. Same-document candidates at least `0.8` similar to an already selected section are pruned, while the first candidate from another document is preserved as cross-document evidence.

Every result includes `packing` metadata. `--debug` additionally reports candidate and graph-expansion counts, similarity source, lambda, per-item relevance and redundancy scores, pruned duplicates, and budget truncation.

## Limits and Evaluation

- CJK n-grams improve lexical matching but do not provide morphology, word segmentation, translation, or synonym understanding.
- Entity rules recognize bounded technical shapes; projects should use explicit front matter for authoritative domain entities.
- Embedding quality depends on the chosen model and target corpus. Repository fixtures verify integration behavior, not universal model quality.
- MMR reduces measured redundancy on the repository fixture, but its best lambda and similarity threshold remain corpus-dependent.

See [Evaluation](Evaluation_Questions.md) for public `eval` commands, regression suites, and the limits of the recorded evidence. See [Operations](Operations.md) for index freshness and provider failure recovery.

## Exact entity queries and Knowledge Cards

Search first checks the normalized complete query against indexed entities, including Chinese names and lowercase configuration keys. Definitions declared only in front matter still return their matched entity even when the section text does not repeat it.

`node` responses include a deterministic Knowledge Card with stable node identity, definitions, source references, relationships, and evidence. The card's `maxChars` budget measures serialized JSON characters (default 4,000). Optional lists and display text are shortened with omission counts or `…`; node identity is preserved. A budget too small for the required structure and truncation diagnostics produces an explicit error. Context adds complete card summaries only when its remaining text budget can accommodate them; Markdown content already packed is preserved.
