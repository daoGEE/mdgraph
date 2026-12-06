---
title: CLI and Config Reference
type: spec
status: active
defines:
  - MDGraphCLIReferenceEN
  - MDGraphConfigReferenceEN
source_refs:
  - src/bin/mdgraph.ts
  - src/config/load-config.ts
  - src/config/limits.ts
  - src/mcp/tools.ts
---

# CLI and Config Reference

Complete reference for MDGraph `1.3.1` CLI commands, MCP tool arguments, and `.mdgraph/config.json` defaults and limits.

## General Conventions

- **Project targeting**: Project-scoped commands accept `--path <path>` (defaulting to `process.cwd()`), removing any need to `cd` in scripts.
- **Structured output**: Data commands accept `--json` for machine-readable JSON; otherwise they print human-readable terminal summaries.
- **Built-in help**: Run `mdgraph help`, `mdgraph help <command>`, or `mdgraph usage [--json]`.

---

## CLI Commands

### Setup, Indexing & Serving

#### `mdgraph init`
Creates `.mdgraph/config.json`, adds local-artifact rules to `.gitignore`, and builds the initial index by default.

| Flag | Description |
|---|---|
| `--docs <glob...>` | Custom Markdown include globs |
| `--no-index` | Write config and `.gitignore` only; skip initial indexing |
| `--path <path>` | Project root directory |

#### `mdgraph index`
Synchronizes Markdown files into `.mdgraph/graph.db` (hash-based incremental mode by default).

| Flag | Description |
|---|---|
| `--full` | Full reparse, rebuild, and SQLite `VACUUM` compaction (clears derived `RELATED_TO` edges) |
| `--semantic` | Generate chunk embeddings using the configured provider |
| `--json` | Output counts and `skippedFiles` JSON |
| `--path <path>` | Project root directory |

#### `mdgraph status`
Inspects index counts, freshness, or SQLite storage breakdown.

| Flag | Description |
|---|---|
| `--freshness` | Compare indexed state against disk files (`fresh` / `stale` / `unknown`) |
| `--storage` | Report SQLite pages, WAL state, path-group sizes, edge distribution, and vectors |
| `--json` | Output structured JSON |
| `--path <path>` | Project root directory |

#### `mdgraph watch`
Watches Markdown and config changes and incrementally updates the index.

| Flag | Description |
|---|---|
| `--semantic` | Maintain embeddings during watch updates |
| `--debounce <ms>` | Debounce interval in milliseconds |
| `--poll` | Explicit filesystem polling fallback (for restricted environments) |
| `--path <path>` | Project root directory |

#### `mdgraph serve`
Starts the stdio MCP server with integrated file watching enabled by default.

| Flag | Description |
|---|---|
| `--mcp` | Run stdio MCP server (required; currently the only serving mode) |
| `--watch` | Keep index fresh in the background (default) |
| `--no-watch` | Read-only snapshot mode over an existing index |
| `--semantic` | Maintain embeddings during watch updates |
| `--debounce <ms>` | Watch debounce delay in milliseconds |
| `--watch-poll` | Enable polling mode for the integrated watcher |
| `--path <path>` | Bound project root directory |

---

### Search & Graph Navigation

#### `mdgraph search <query>`
Combines FTS5 (with CJK n-grams), exact entity matching, and optional vector search via RRF fusion.

| Flag | Description |
|---|---|
| `--limit <number>` | Maximum results (defaults to `search.defaultLimit`) |
| `--semantic` | Include indexed semantic vectors in ranking |
| `--explain` | Output FTS query, entity candidates, RRF channels, and scoring details |
| `--json` | Output structured JSON |
| `--path <path>` | Project root directory |

#### `mdgraph context <query>`
Packs top-ranked sections plus bounded graph neighbors within a character budget.

| Flag | Description |
|---|---|
| `--packing <strategy>` | `mmr-style-document-round-robin` (default) or `mmr` |
| `--mmr-lambda <number>` | MMR relevance vs. diversity weight from `0` to `1` |
| `--prefer-type <type>` | Prioritize the top direct hit of a chosen `DocumentKind` (10 types) |
| `--debug` | Include seed counts, expanded edges, per-item MMR scores, and truncation counts |
| `--json` | Output structured JSON |
| `--path <path>` | Project root directory |

#### `mdgraph node <query>`
Resolves a document (title, path, or `id`), section (`path#anchor`), entity, source ref, chunk, or node ID; attaches a Knowledge Card (`card`) and optional multi-hop graph traversal.

| Flag | Description |
|---|---|
| `--direction <in\|out>` | Traverse incoming or outgoing edges (defaults to `in` when traversal is requested) |
| `--depth <number>` | Maximum traversal hops (positive integer, default `1`) |
| `--limit <number>` | Maximum traversal paths returned (positive integer, default `50`) |
| `--json` | Output structured JSON |
| `--path <path>` | Project root directory |

#### `mdgraph trace <from> <to>`
Finds an explainable path between two resolved nodes.

| Flag | Description |
|---|---|
| `--depth <number>` | Maximum graph depth (positive integer, default `6`) |
| `--json` | Output structured JSON |
| `--path <path>` | Project root directory |

---

### Governance, Experimental Workflows & Semantics

#### `mdgraph doctor`
Audits dead links, orphan docs, stale `source_refs`, duplicate IDs, deprecated references, front-matter syntax, content risks, and storage anomalies.

| Flag | Description |
|---|---|
| `--strict` | Exit non-zero if any summary issue count other than `documents` is `> 0` |
| `--fail-on <severity>` | Exit non-zero when warnings at or above `error`, `warn`, or `info` exist |
| `--changed` | Scope checks to changed Git worktree Markdown files plus one-hop neighbors (mutually exclusive with `--since`) |
| `--since <ref>` | Scope checks to Markdown files changed since a Git ref plus one-hop neighbors |
| `--json` | Output structured JSON |
| `--path <path>` | Project root directory |

#### `mdgraph query <expression>` (experimental)
Bounded typed DSL for filtering and sorting documents by metadata, tags, dates, outgoing edges, and doctor health (see [Governance and Wiki Workflow](Governance_and_Wiki.md#structured-document-query-experimental)). Accepts `--json` and `--path`.

#### `mdgraph semantic status`
Reports embedding provider capability, runtime availability, vector coverage, and reindex guidance. Accepts `--json` and `--path`.

#### `mdgraph relationships derive` (experimental)
Explicitly derives low-weight symmetric `RELATED_TO` edges from a complete `semantic-model` vector index.

| Flag | Description |
|---|---|
| `--threshold <number>` | Minimum independent chunk cosine similarity (`0.75` to `1`, default `0.86`) |
| `--max-neighbors <number>` | Maximum reciprocal neighbors per document (`1` to `10`, default `3`) |
| `--min-evidence <number>` | Required independent section pairs (`2` to `4`, default `2`) |
| `--dry-run` | Evaluate gates and print candidates without mutating the database |
| `--json` | Output gate and derivation report |
| `--path <path>` | Project root directory |

#### `mdgraph wiki` (experimental)
Deterministic Wiki planning, evidence briefing, impact status, and read-only verification (never generates or overwrites prose):

- `mdgraph wiki plan --out <file> [--from <file>] [--wiki-dir <dir>] [--json] [--path <path>]`
- `mdgraph wiki brief <page-id> --plan <file> [--max-chars <number>] [--json] [--path <path>]`
- `mdgraph wiki status <wiki-dir> --plan <file> [--json] [--path <path>]`
- `mdgraph wiki verify <wiki-dir> --plan <file> [--json] [--path <path>]`

---

### CI, Evaluation & Interoperability

| Command | Key flags | Purpose |
|---|---|---|
| `mdgraph eval` | `--query-set <alpha\|cjk>`, `--query-mode <auto\|keyword\|semantic>`, `--limit <n>`, `--json`, `--path <path>` | Run built-in retrieval evaluation cases against an indexed project |
| `mdgraph diff` | `--base <ref>` (required), `--json`, `--path <path>` | Compare current graph against a temporary index of a Git base ref |
| `mdgraph report` | `--eval`, `--bundle <dir>`, `--base <ref>`, `--benchmark <file>`, `--previous-report <file>`, `--json`, `--path <path>` | Aggregate counts, storage, doctor, eval, diff, and benchmark deltas for CI |
| `mdgraph bundle create` | `--profile private`, `--json`, `--path <path>` | Create a private workflow snapshot under `.mdgraph/bundles/private/` |
| `mdgraph bundle verify <dir>` | `--json`, `--path <path>` | Verify bundle integrity and workspace freshness |
| `mdgraph export graphjson` | `--json`, `--path <path>` | Export deterministic structural `mdgraph-graphjson` |
| `mdgraph export mermaid trace <from> <to>` | `--depth <n>`, `--json`, `--path <path>` | Render a `trace` result as Mermaid flowchart text |
| `mdgraph export markdown-index` | `--path <path>` | Export a WikiLink Markdown graph index |
| `mdgraph export docs-site` | `--json`, `--path <path>` | Export lightweight docs-site adapter JSON |
| `mdgraph export source-bridge` | `--provider json`, `--artifact <file>`, `--json`, `--path <path>` | Match `source_refs` against an external JSON artifact |
| `mdgraph import graphjson <file>` | `--verify` (required), `--json` | Read-only validation of a GraphJSON export (no merge import) |
| `mdgraph usage` | `--json`, `--path <path>` | Print agent-friendly workflows and command examples |

---

## MCP Tools and Arguments

The five MCP tools enforce `additionalProperties: false`:

| Tool | Required | Optional |
|---|---|---|
| `mdgraph_status` | none | `projectPath` |
| `mdgraph_search` | `query` | `limit` (positive integer, max `500`), `projectPath` |
| `mdgraph_context` | `query` | `knownFiles` (`string[]`), `maxChars` (positive integer, max `1000000`), `packingStrategy` (`mmr-style-document-round-robin` \| `mmr`), `preferType` (10 `DocumentKind` values), `projectPath` |
| `mdgraph_node` | `query` | `direction` (`in` \| `out`), `depth` (positive integer), `limit` (positive integer), `projectPath` |
| `mdgraph_trace` | `from`, `to` | `depth` (positive integer, max `24`), `projectPath` |

---

## `.mdgraph/config.json` Reference

Missing config fields inherit defaults safely; unknown keys are ignored during merge. Numeric and path bounds are enforced as safety contracts.

### Default configuration

```json
{
  "docs": {
    "include": ["**/*.md", "**/*.mdx"],
    "exclude": []
  },
  "index": {
    "parseMdx": false,
    "followGitignore": true,
    "maxFileBytes": 524288
  },
  "search": {
    "defaultLimit": 8,
    "maxDepth": 2,
    "maxContextChars": 28000,
    "highFrequencyEntityThreshold": 50
  },
  "entities": {
    "enabledKinds": [
      "symbol",
      "api_route",
      "error_code",
      "config_key",
      "file_path",
      "command",
      "package",
      "concept"
    ],
    "stopEntities": ["Config", "Error", "Service", "API", "User", "Data"]
  },
  "embedding": {
    "enabled": false,
    "provider": "local-hash",
    "model": "mdgraph-local-hash-v1",
    "dimensions": 128,
    "endpoint": "http://127.0.0.1:11434",
    "timeoutMs": 30000,
    "batchSize": 16
  }
}
```

### Fields & hard limits

| Key | Default | Limits & notes |
|---|---|---|
| `docs.include` | `["**/*.md", "**/*.mdx"]` | Glob patterns for candidate files (`.mdx` requires `index.parseMdx: true`) |
| `docs.exclude` | `[]` | Applied in addition to built-in excludes |
| `index.parseMdx` | `false` | Enables `.mdx` parsing |
| `index.followGitignore` | `true` | Applies ordered `.gitignore` rules from repo root downward |
| `index.maxFileBytes` | `524288` (512 KiB) | Max `50 MiB` (`52428800`); oversized files are skipped and reported |
| `search.defaultLimit` | `8` | Max `500` |
| `search.maxDepth` | `2` | Max `24` |
| `search.maxContextChars` | `28000` | Max `1000000` |
| `search.highFrequencyEntityThreshold` | `50` | Max `1000000` |
| `entities.enabledKinds` | 8 standard kinds | Also supports `"decision"` |
| `entities.stopEntities` | 6 common words | Suppresses inferred references; explicit `defines` ignore this list |
| `embedding.enabled` | `false` | Enables local or Ollama vector indexing |
| `embedding.provider` | `"local-hash"` | `"local-hash"` (compatibility lexical hash) or `"ollama"` |
| `embedding.model` | `"mdgraph-local-hash-v1"` | e.g. `"nomic-embed-text"` for Ollama |
| `embedding.dimensions` | `128` | Max `16384` (`768` for `nomic-embed-text`) |
| `embedding.endpoint` | `"http://127.0.0.1:11434"` | Rejects URLs containing embedded credentials; non-loopback hosts are surfaced in `semantic status` |
| `embedding.timeoutMs` | `30000` | Covers response headers and full body; max `600000` |
| `embedding.batchSize` | `16` | Max `1024` |

### Built-in excludes

Always excluded regardless of `docs.exclude`:

- `**/node_modules/**`, `**/dist/**`, `**/build/**`, `**/coverage/**`
- `**/.git/**`, `**/.mdgraph/**`
- `**/.next/**`, `**/.turbo/**`, `**/.cache/**`
- `temp/**`, `**/temp/**`, `tmp/**`, `**/tmp/**`
