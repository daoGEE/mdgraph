---
title: Retrieval and Context
type: guide
status: active
source_refs:
  - src/query/search.ts
  - src/query/context-builder.ts
  - src/query/knowledge-card.ts
  - src/query/node-traversal.ts
  - src/extraction/entity-extractor.ts
  - src/semantic/provider.ts
  - src/semantic/ollama-provider.ts
---

# Retrieval and Context

By default, MDGraph combines **deterministic full-text search, exact entity matching, and graph expansion** without requiring any language model or vector service. Optional Ollama embeddings and true Maximal Marginal Relevance (MMR) packing can be enabled explicitly.

## Search Channels and RRF Fusion

`mdgraph search` runs up to three explainable channels and merges them with **Reciprocal Rank Fusion (RRF)**:

1. **FTS5 full-text channel (with CJK n-grams)**
   Indexes section chunks via an external-content FTS5 table. Queries deduplicate terms and allocate up to 48 tokens across the start and end of query groups—Latin identifiers, numeric versions, and dates retain dedicated groups, while continuous CJK text adds two- and three-character n-grams.
   - When a query group exceeds 12 grams, the candidate pool scales with corpus size up to 128 entries, ordering FTS candidates by query-group coverage normalized by `sqrt(max(300, sectionChars) / 300)` with BM25 as a tie-breaker.
   - Short keyword queries retain the raw BM25 contribution.
2. **Exact entity channel**
   Matches normalized full queries against indexed entities (including CJK names and lowercase config keys). Entities declared only in front matter `defines` still match even if omitted from body prose.
3. **Optional semantic vector channel (Ollama)**
   Active only when a `semantic-model` provider is configured, indexed, and requested. It augments deterministic channels rather than replacing them.

When multiple channels find the same document or section, RRF retains the strongest base score while merging match reasons and entities (e.g. `RRF fusion (fts#1, entity#1)`), adjusted by document lifecycle status and trust tier.

> **Scope note**: CJK n-grams improve lexical recall on unsegmented text, but remain lexical matching rather than synonym or morphological understanding.

---

## Optional Local Embeddings (Ollama)

Embeddings are disabled by default (`embedding.enabled: false`). The built-in `local-hash` provider is a deterministic lexical feature hash preserved for compatibility, not a semantic language model. To enable true local semantic retrieval via Ollama:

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

Index the full corpus and verify before querying:

```bash
mdgraph index --full --semantic --path "/path/to/project"
mdgraph semantic status --path "/path/to/project"
mdgraph search --semantic --path "/path/to/project" "session timeout recovery"
```

- **Atomic writes**: Vectors are computed before SQLite mutations begin; provider errors leave the existing graph untouched.
- **Graceful fallback**: If Ollama is unreachable, times out, lacks the model, or vector coverage is incomplete, queries automatically fall back to FTS5, entity, and graph retrieval with an additive `semanticDiagnostic`.

---

## Context Packing and Graph Expansion

`mdgraph context` (and `mdgraph_context`) starts from top-ranked search sections, performs bounded expansion over non-containment edges, and packs sections within `maxChars`.

### Selection Priority and `knownFiles`

Candidates share a single `maxChars` budget in this priority order:

1. **Known files (`knownFiles`)**: Accepts document paths, explicit `path#anchor` targets, and indexed source refs. Short documents contribute full sections within their share; longer documents contribute up to four file-scoped FTS sections (BM25 order) plus an overview, redistributing unused capacity across files.
2. **Direct search hits**: Ordered by relevance. Long queries share the remaining budget proportionally to candidate length; short queries allocate an initial share across up to six direct candidates.
3. **Graph-expanded neighbors**: Traversed across `LINKS_TO`, `DEPENDS_ON`, `IMPLEMENTS`, and `REFERENCES_SOURCE` edges in document-round-robin order, preserving the full `edgePath`.

### Packing Strategies and Type Preference

- **Default (`mmr-style-document-round-robin`)**: Introduces known files first, preserves direct-hit relevance order, and round-robins graph neighbors by document—preventing a top document's sections from being buried behind weaker docs while remaining fast and deterministic.
- **True MMR (`--packing mmr` / `packingStrategy: "mmr"`)**: Within each priority tier, maximizes:
  ```text
  lambda * queryRelevance - (1 - lambda) * maximumSimilarityToSelected
  ```
  Uses stored vectors for candidate similarity when both chunks have them, otherwise falls back to deterministic Unicode-token Jaccard similarity. Same-document candidates with similarity `>= 0.8` to an already selected section are pruned, while every distinct document's first candidate is preserved. Tune with `--mmr-lambda <0..1>`.
- **Preferred document type (`--prefer-type` / `preferType`)**: Promotes the top-ranked direct hit of the chosen `DocumentKind` (such as `runbook` during incident response) to the first direct-hit slot without excluding other types.

### Excerpt Recovery Fields

Partial sections start around the most query-relevant paragraph, carry `truncated: true`, and report exact `lines` (`start` / `end`). Items retain `nodeId`, `documentId`, `sectionId`, `anchor`, `sourceRefs`, and `riskNotes` for targeted follow-up reads.

Inspect scoring and pruning details with:

```bash
mdgraph context --packing mmr --mmr-lambda 0.65 --debug --json \
  --path "/path/to/project" "session recovery"
```

---

## Node Traversal and Knowledge Cards

### Multi-hop Graph Traversal

Pass `--direction` (`in` or `out`), `--depth`, or `--limit` to `mdgraph node` (or `mdgraph_node`) to inspect upstream or downstream impact:

```bash
mdgraph node "src/auth/AuthService.ts" --direction in --depth 2 --path "/path/to/project"
```

- Paths are sorted by hop count and retain each step's edge direction (`edgeFromId` / `edgeToId`), kind, provenance, and confidence.
- Querying a document checks edges across all of its sections; if a path continues through another section of the same document, `viaDocument` identifies the bridge document.

### Dynamic Knowledge Cards (Experimental)

`node` assembles a non-persisted `card` summarizing identity, definitions, source refs, related documents, and bounded `nextReads`. References carry an `association` tag distinguishing:
- `direct`: Facts owned directly by the node.
- `inherited`: Document-level context inherited by a section.
- `related`: Indirect background reached through linked entities or documents (does not imply an entity directly implements every cited file).

Card JSON defaults to a `4,000`-character budget, prioritizing `direct` facts during truncation. `context` adds `cardSummary` to top items only from spare character budget left after original Markdown content is packed.
