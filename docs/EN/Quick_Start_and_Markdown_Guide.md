---
title: Quick Start and Markdown Guide
type: guide
status: active
defines:
  - MDGraphQuickStart
  - MDGraphMarkdownConventions
source_refs:
  - src/bin/mdgraph.ts
  - src/parser/frontmatter.ts
  - src/extraction/graph-builder.ts
  - src/extraction/entity-extractor.ts
---

# Quick Start and Markdown Guide

This guide covers two essentials: getting MDGraph running on your project in five minutes, and authoring Markdown front matter, links, and headings so MDGraph builds an accurate document graph.

## Requirements and Installation

MDGraph runs locally without cloud services, LLMs, or external embedding APIs. Your runtime requires:

- Node.js `>= 22.5.0`.
- Built-in `node:sqlite` with **FTS5** enabled (stock `22.5.0` and `22.13.0` builds may omit FTS5; use Node `22.23.2+` or `26.5.0+`).

Install the CLI globally and verify:

```bash
npm install -g @daogee/mdgraph
mdgraph --version
```

> When a command exits with code `0`, any experimental `node:sqlite` warning from Node.js is purely informational.

---

## Five-Minute Quick Start

### 1. Initialize your project

Replace `/path/to/project` with your repository root (keep quotes if paths contain spaces):

```bash
mdgraph init --path "/path/to/project"
```

This does three things:
1. Creates `.mdgraph/config.json` (safe to commit and share with your team).
2. Updates root `.gitignore` to exclude local artifacts such as `.mdgraph/graph.db`.
3. Scans project `.md` files and builds the initial SQLite graph (pass `--no-index` to generate config only).

To scope scanning to specific folders from the start, pass `--docs`:

```bash
mdgraph init --path "/path/to/project" --docs "docs/**/*.md" "README.md"
```

### 2. Verify index readiness

```bash
mdgraph status --freshness --path "/path/to/project"
```

Verify that:
- `Documents` count is greater than `0`.
- Freshness state is `fresh`.

If `Documents` is `0`, check `.gitignore`, `docs.include`, and `docs.exclude` in `.mdgraph/config.json`, adjust them, and rerun `mdgraph index --path "/path/to/project"`.

### 3. Pick the right query command

| Command | When to use it | Example |
|---|---|---|
| `context` | Cross-document task briefs packed within a character budget (primary agent workflow) | `mdgraph context --path "/path/to/project" "session recovery policy"` |
| `search` | Fast lookup by keyword, entity, config key, or error code | `mdgraph search --path "/path/to/project" "AUTH_RETRY_LIMIT"` |
| `node` | Inspect a known doc, section, entity, or source ref with its Knowledge Card and graph neighborhood | `mdgraph node --path "/path/to/project" "src/auth/session.ts" --direction in --depth 2` |
| `trace` | Explain how two known nodes connect across the graph | `mdgraph trace --path "/path/to/project" "ADR-001" "src/cache/redis.ts"` |

### 4. Keep the graph fresh

- **Manual sync**: Run `mdgraph index --path "/path/to/project"` after editing Markdown. Incremental mode hashes bytes and updates only changed files; add `--full` to rebuild and compact the SQLite database.
- **Automatic sync for agents**: Running `mdgraph serve --mcp --path "/path/to/project"` watches Markdown changes automatically in the background (see [Agent Integration](Agent_Integration.md)).

---

## Authoring Graph-Friendly Markdown

MDGraph works out of the box on plain Markdown. However, adding lightweight front matter and consistent links enables lifecycle checks, source-to-doc impact tracing, and richer graph expansion.

### 1. Declare identity and relationships in front matter

Add YAML front matter at the top of key design docs, ADRs, APIs, and runbooks:

```yaml
---
id: auth-v2-design
title: Authentication Service v2 Design
type: design
status: active
trust_tier: authored
tags: [auth, session]
defines:
  - AuthService
  - SessionTimeoutError
depends_on:
  - docs/adr/adr-001-cache-policy.md
implements:
  - src/auth/AuthService.ts
source_refs:
  - config/auth.json
supersedes:
  - docs/auth-v1-design.md
---
```

Supported fields and how they map into the graph:

| Field | Type | Description & defaults | Graph effect |
|---|---|---|---|
| `id` | string | Logical document identifier; defaults to relative path | Stable target for cross-doc refs; duplicate IDs are kept separately by path and flagged by `doctor` |
| `title` | string | Document title; falls back to first H1 or filename | Used in display, title matching, and structured queries |
| `type` | enum | Document kind, default `other`. Allowed: `spec`, `design`, `adr`, `api`, `runbook`, `incident`, `meeting`, `guide`, `memory`, `other` | Enables `context --prefer-type` prioritization and `query` filtering |
| `status` | string | Lifecycle status, default `active` (e.g. `draft`, `accepted`, `deprecated`, `superseded`) | Influences ranking and triggers `doctor` warnings when deprecated/superseded docs are still linked |
| `trust_tier` | enum | Source trust, default `authored`. Allowed: `authored`, `generated`, `validated`, `external`, `untrusted` | Adjusts search ranking and adds risk notes for lower-trust tiers |
| `tags` | string / array | Custom taxonomy labels | Filterable via `tag:` in structured `query` |
| `defines` | string / array | Authoritative entities defined by this document | Emits `DEFINES` edges (`confidence: 1.0`), bypassing `stopEntities` |
| `depends_on` | string / array | Earlier decisions, specs, or entities depended upon | Emits `DEPENDS_ON` edges (resolves to documents when found, otherwise entities) |
| `supersedes` | string / array | Older documents replaced by this document | Emits `SUPERSEDES` edges |
| `deprecated_by` | string / array | Newer documents replacing this document | Emits `DEPRECATED_BY` edges |
| `implements` | string / array | Source files directly implemented or specified here | Creates `SourceRef` nodes with `IMPLEMENTS` edges |
| `source_refs` | string / array | Related source, script, or config paths | Creates `SourceRef` nodes with `REFERENCES_SOURCE` edges |

> Use POSIX-style project-relative paths (such as `src/indexer.ts`) in `implements` and `source_refs`. This lets agents query `mdgraph node "src/indexer.ts" --direction in` to discover every document affected by a code change.

### 2. Structure headings and links

- **Headings define retrieval sections**: Each Markdown heading starts a `section` ending before the next heading at any depth. Anchors (`#anchor`) and line ranges (`start`–`end`) are tracked per section. Keep each section focused on one topic so context packing stays sharp.
- **Link with standard Markdown links or WikiLinks**:
  - Standard relative link: `[Recovery Runbook](../runbooks/auth-retry.md#recovery)`
  - WikiLink: `[[auth-retry]]` or `[[auth-retry#recovery|Retry Recovery]]`

  Both emit `LINKS_TO` edges (`confidence: 0.9`) that graph expansion traverses in both directions.
- **Disambiguate shared filenames**: If your repository has multiple files sharing a name (e.g. multiple `README.md` files, or both `guide.md` and `guide.mdx`), include the relative path and file extension (`docs/auth/README.md`) in links and front matter.

### 3. Signal entities cleanly

MDGraph uses deterministic, precision-first rules so ordinary prose words are not promoted to noisy graph nodes:

| Authoring construct | Extracted signal | Examples |
|---|---|---|
| `defines` front matter | Authoritative **definition (`DEFINES`)** | `defines: [LoginFlow, RedisTimeoutError]` |
| `## Defines` / `## Definitions` / `## 定义` section | List items become **definitions (`DEFINES`)** | `- \`CachePolicy\`: eviction rules`<br>`- AuthService: entry point` |
| Technical headings | Headings shaped like symbols, routes, or config keys become **definitions** | `## GET /api/auth/login`, `## AuthService` |
| Standalone inline code | Complete symbols, routes, error codes, commands, or paths become **references (`REFERENCES`)** | `` `LoginFlow` ``, `` `ERR_TIMEOUT` ``, `` `src/auth.ts` `` |
| Prose & fenced code | Prose extracts API routes, error codes, and dotted/uppercase config keys; code blocks extract declarations and type refs | `POST /api/login`, `AUTH_RETRY_LIMIT`, `class TokenStore` |

> Ordinary natural-language words (including CJK prose nouns) are not guessed as entities. Place important domain concepts in `defines`, under a `## Defines` section, or wrap them in inline backticks.

---

## Common Troubleshooting

- **`Documents: 0` after indexing**: Check `docs.include` and `docs.exclude` in `.mdgraph/config.json` and ensure `.gitignore` does not ignore your docs folder. For `.mdx` files, set `"parseMdx": true` under `index`.
- **`sqlite_fts5_unavailable` error**: Your Node.js build lacks FTS5 inside `node:sqlite`. Upgrade to a newer Node 22 build (e.g. `22.23.2+`) or Node 26+.
- **`ambiguous_document` on `node` or `trace`**: Multiple documents share that title or `id`. Retry with the exact project-relative path (including `.md`/`.mdx` extension and `#anchor` if targeting a section).

---

## Next Steps

- Connect Claude Code, Cursor, Codex CLI, or Copilot Chat: [Agent Integration](Agent_Integration.md).
- Look up every CLI flag and configuration limit: [CLI and Config Reference](CLI_and_Config_Reference.md).
- Understand scoring, CJK matching, Ollama embeddings, and MMR: [Retrieval and Context](Retrieval_and_Context.md).
- Run `doctor`, structured `query`, or maintain a Wiki: [Governance and Wiki Workflow](Governance_and_Wiki.md).
- Manage watch health, caches, and recovery: [Operations](Operations.md).
