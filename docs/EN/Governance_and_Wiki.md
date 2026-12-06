---
title: Governance and Wiki Workflow
type: guide
status: active
source_refs:
  - src/analysis/doctor.ts
  - src/query/structured-query.ts
  - src/query/structured-query-executor.ts
  - src/relationships/derive-related.ts
  - src/wiki/wiki-plan.ts
  - src/wiki/wiki-status.ts
  - src/wiki/wiki-evidence.ts
  - src/wiki/wiki-dependencies.ts
---

# Governance and Wiki Workflow

Alongside retrieval, MDGraph provides four CLI governance and maintenance workflows: `doctor` health audits, structured metadata `query` (experimental), opt-in `relationships derive` (experimental), and deterministic `wiki` planning and verification (experimental). None of them expand the five-tool MCP surface or rewrite your Markdown prose.

---

## Health Audits with `mdgraph doctor`

`mdgraph doctor` catches broken links, orphan docs, stale source references, duplicate IDs, lifecycle conflicts, front-matter syntax errors, and storage anomalies.

### Common checks

```bash
# Full repository audit as JSON
mdgraph doctor --json --path "/path/to/project"

# Check only Git worktree changes (+ one-hop neighbors), ideal before commit
mdgraph doctor --changed --fail-on warn --path "/path/to/project"

# Check changes since main (+ one-hop neighbors), ideal for PR CI
mdgraph doctor --since main --fail-on error --json --path "/path/to/project"
```

- `--fail-on <error|warn|info>`: Exits non-zero when any warning meets or exceeds the threshold severity.
- `--strict`: Legacy gate; exits non-zero whenever any summary issue count other than `documents` is `> 0`.
- `--changed` / `--since <ref>`: Adds `scope` metadata and restricts graph warnings to changed Markdown paths plus directly linked one-hop neighbors. Stale indexes emit a read-only freshness diagnostic instead of mixing current disk files with outdated graph state.

### Key warning categories

- **Links & identity**: `link.dead`, `link.ambiguous`, `link.non_posix_path`, `document.duplicate_identity`.
- **Sources & entities**: `source_ref.missing`, `definition.missing`, `definition.duplicate`, `document.orphan`, `document.weakly_linked`.
- **Lifecycle & governance**: `document.deprecated_referenced`, `document.superseded_referenced`, `graph.missing_decision_link`.
- **Parsing & content risk**: `document.parse_failed`, `front_matter.invalid_yaml` / `unclosed` / `invalid_field`, `tag.invalid_format`, `content.risk` (prompt-injection strings, active HTML/data URIs, or hidden Unicode format controls).
- **Storage**: `storage.generated_path_indexed`, `storage.database_oversized`, `storage.fts_shadow_large`, `storage.high_degree_node`, `storage.vector_anomaly`.

---

## Structured Document Query (Experimental)

Use `mdgraph query` for deterministic metadata filtering and auditing rather than relevance-ranked search:

```bash
mdgraph query 'type:adr AND status:accepted' --json --path "/path/to/project"
mdgraph query 'type:adr AND edge.IMPLEMENTS ~ auth' --json --path "/path/to/project"
mdgraph query 'type:runbook AND health:dead_link ORDER BY updated DESC' --json --path "/path/to/project"
mdgraph query 'updated >= 2026-06-21 AND NOT status:draft LIMIT 25' --json --path "/path/to/project"
```

### Syntax & fields

```text
query       := expression [ORDER BY sort ("," sort)*] [LIMIT integer]
expression  := or-expression
or          := and (OR and)*
and         := unary (AND unary)*
unary       := NOT unary | "(" expression ")" | predicate
predicate   := field operator value
operator    := = | != | ~ | !~ | < | <= | > | >= | :
sort        := sortable-field [ASC | DESC]
```

- `:` aliases `=`; keywords and field names are case-insensitive; quote values containing spaces. `AND` binds tighter than `OR`.
- `~` / `!~` perform case-insensitive substring matching (`%` and `_` are literal characters). Dates accept `YYYY-MM-DD` or ISO timestamps.
- Input limits: 10,000 chars, 256 tokens, 64 predicates, nesting depth 24, 3 sort fields, and `LIMIT 1..500`.

| Field | Meaning | Operators |
|---|---|---|
| `type` | Document kind | `=`, `!=`, `~`, `!~` |
| `status` | Lifecycle status | `=`, `!=`, `~`, `!~` |
| `trust` / `trust_tier` | Trust tier | `=`, `!=`, `~`, `!~` |
| `path`, `title` | Indexed path or title | `=`, `!=`, `~`, `!~` |
| `updated` / `updated_at` | Source file mtime captured at index time | `=`, `!=`, `<`, `<=`, `>`, `>=` |
| `indexed` / `indexed_at` | Indexing timestamp | `=`, `!=`, `<`, `<=`, `>`, `>=` |
| `tag` / `tags` | Front-matter tags | `=`, `!=`, `~`, `!~` |
| `edge` | Presence of an outgoing edge kind | `=`, `!=` |
| `edge.<KIND>` | Outgoing edge whose target matches ID, path, title, anchor, entity, or source ref | `=`, `!=`, `~`, `!~` |
| `health` | Doctor health class | `=`, `!=` |

`health` supports `dead_link`, `orphan`, `stale_source_ref`, `missing_definition`, `weakly_linked`, `possible_contradiction`, and `content_risk` (requires a fresh index). Sortable fields: `path`, `title`, `type`, `status`, `trust`, `updated`, `indexed`.

> **Safety boundary**: Values compile strictly into bound SQL parameters with closed-enum whitelisting. Arbitrary front-matter keys, incoming-edge predicates, joins, and raw SQL are unsupported.

---

## Derived Related-Document Edges (Experimental)

To connect semantically close documents that lack explicit links, run `relationships derive` over a complete real embedding index:

```bash
# 1. Build a complete semantic-model index
mdgraph index --full --semantic --path "/path/to/project"

# 2. Preview candidates with dry-run
mdgraph relationships derive --dry-run --json --path "/path/to/project"

# 3. Persist symmetric RELATED_TO edges
mdgraph relationships derive --threshold 0.86 --max-neighbors 3 --min-evidence 2 --json --path "/path/to/project"
```

### Gates & lifecycle

- **Prerequisites**: Fresh index with zero parse failures; a configured `semantic-model` provider such as Ollama (`local-hash` is rejected); complete vector coverage; `threshold >= 0.75` (default `0.86`); `max-neighbors` in `1..10` (default `3`); `min-evidence` independent section pairs in `2..4` (default `2`).
- **Safety budgets**: Fails cleanly instead of silently truncating if work exceeds 250,000 doc pairs, 2,000,000 section-vector comparisons, or 100,000,000 component comparisons.
- **Isolation**: Stored as low-weight (`weight: 2`) directed pairs with `embedding_similarity` provenance. They assist `context`, `trace`, and structured edge queries, but are excluded from `doctor` orphan/weak-link counts.
- **Disposable layer**: Non-dry runs atomically replace prior derived edges; document edits prune touching derived edges and `--full` rebuilds drop the entire layer.

---

## Project Wiki Planning & Verification (Experimental)

MDGraph's `wiki` commands plan pages, assemble evidence briefs, and verify maintenance state, while the host agent or human author owns every word of the Wiki prose.

### Maintenance loop

```bash
# 1. Create an initial v2 WikiPlan
mdgraph wiki plan --wiki-dir wiki --out .mdgraph/wiki-plan.json --path "/path/to/project"

# 2. Check page status (read-only: current / needs_update / missing / orphaned)
mdgraph wiki status wiki --plan .mdgraph/wiki-plan.json --json --path "/path/to/project"

# 3. Refresh plan after doc edits (preserves authored selections & adds suggestions)
mdgraph wiki plan --from .mdgraph/wiki-plan.json --out .mdgraph/wiki-plan.next.json --path "/path/to/project"

# 4. Fetch a bounded brief for an affected page
mdgraph wiki brief architecture --plan .mdgraph/wiki-plan.next.json --json --path "/path/to/project"

# 5. Verify front matter, relative links, and evidence hashes after editing
mdgraph wiki verify wiki --plan .mdgraph/wiki-plan.next.json --json --path "/path/to/project"
```

### Page maintenance front matter

Keep these fields at the top of each Wiki page (`source_docs` and `source_refs` must be arrays of project-relative paths, or `[]` when empty):

```yaml
---
wiki_id: architecture
evidence_hash: "<evidenceHash from current wiki brief>"
source_docs:
  - docs/EN/Architecture_and_Contracts.md
source_refs:
  - src/indexer.ts
---
```

- **Preserves author control**: `wiki plan --from` keeps existing page IDs, titles, outlines, and selected dependencies intact, placing newly discovered candidates in `suggestions.pages` and `suggestions.sources`. Supply `--wiki-dir` when migrating a v1 plan.
- **Per-page dependency hashing**: Each page carries its own `dependencySnapshot` and `evidenceHash`, so unrelated repository edits do not force unaffected Wiki pages to be rewritten.
- **Scope of verification**: `wiki verify` validates plan shape, maintenance fields, reachable `source_refs`, current `evidence_hash`, and relative Markdown links inside the Wiki (exiting non-zero on failure). `valid: true` confirms maintenance/evidence alignment (`scope: maintenance-and-evidence`, `contentReview: not-evaluated`), not natural-language prose accuracy.
- **Never deletes orphaned pages**: Extra pages are flagged as `orphaned` for human review.
- See the bundled reusable skill at [`agent-pack/skills/wiki-authoring/SKILL.md`](../../agent-pack/skills/wiki-authoring/SKILL.md).
