<div align="center">

# MDGraph

### Find the project documentation your coding agent needs.

**MDGraph indexes project Markdown into a local graph, returning relevant original sections, document relationships, and explicit selection reasons to coding agents.**

[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](https://opensource.org/licenses/MIT)
[![CI](https://github.com/daoGEE/mdgraph/actions/workflows/ci.yml/badge.svg)](https://github.com/daoGEE/mdgraph/actions/workflows/ci.yml)
[![Node](https://img.shields.io/badge/Node-22%2B%20with%20FTS5-brightgreen.svg)](https://nodejs.org/)
[![Release](https://img.shields.io/github/v/release/daoGEE/mdgraph?include_prereleases&label=release)](https://github.com/daoGEE/mdgraph/releases)

<a href="./README-ZH.md">简体中文</a> · <a href="./docs/EN/README.md">Documentation</a> · <a href="./docs/EN/Quick_Start_and_Markdown_Guide.md">Quick Start</a> · <a href="./docs/EN/Agent_Integration.md">Agent Integration</a>

</div>

A coding task often depends on an architecture decision, an API spec, and an operational runbook living in separate files. MDGraph combines full-text search, deterministic technical entities, and explicit graph expansion to pack relevant original sections within a character budget—keeping file paths, line numbers, and reasons so your agent can cite or continue reading.

Core indexing and retrieval run locally in SQLite **without cloud APIs, LLMs, or external vector stores**. MDGraph surfaces grounded documentation evidence while your coding agent handles reasoning and edits.

---

## A Real Cross-Document Query

Suppose MCP file watching reports `coverageReliable: false` after `ENOSPC`. Your agent needs both the recovery rules and the server setup that manages that watcher.

```mermaid
flowchart LR
    query["Query<br/>coverageReliable"]
    operations["Operations<br/>Direct match<br/>Watch health & ENOSPC recovery"]
    quickstart["Quick Start Guide<br/>Next Steps"]
    integration["Agent Integration<br/>Graph expansion<br/>MCP server setup"]

    query ==>|Keyword match| operations
    quickstart -->|Markdown link| operations
    quickstart -.->|Markdown link / graph expansion| integration

    classDef neutral fill:#f8fafc,stroke:#64748b,color:#334155;
    classDef direct fill:#eff6ff,stroke:#2563eb,color:#1e3a8a,stroke-width:2px;
    classDef related fill:#fffbeb,stroke:#b45309,color:#78350f,stroke-width:2px;
    class query,quickstart neutral;
    class operations direct;
    class integration related;
    linkStyle 0 stroke:#2563eb,stroke-width:3px;
    linkStyle 1 stroke:#64748b,stroke-width:1.5px;
    linkStyle 2 stroke:#b45309,stroke-width:2px;
```

The excerpts below come from a live CLI run over this repository's `docs/EN/` documents with embeddings disabled (`[...]` marks omitted lines):

```text
$ mdgraph context "coverageReliable"

## 1. docs/EN/Operations.md:60
Reason: FTS5 content match; RRF fusion (fts#1)
[...]
> **Runtime OS watch errors**: Startup registration errors are fatal. Runtime errors like `ENOSPC` or `EMFILE` set `coverageReliable: false`; even if a subsequent manual or triggered index succeeds, missed native events cannot be proved recovered, so health remains `degraded` until restart.

## 2. docs/EN/Agent_Integration.md:12
Reason: graph expansion via Operations <--LINKS_TO/markdown_link/0.9-- Next Steps | Next Steps --LINKS_TO/markdown_link/0.9--> Agent Integration
[...]
MDGraph exposes a compact, five-tool stdio MCP server for coding agents. Host setup stays minimal: every client launches the same MCP server and instructs the agent to consult MDGraph before manually reading across Markdown trees.
```

Even though [Agent Integration](./docs/EN/Agent_Integration.md) does not mention `coverageReliable`, MDGraph traverses maintained links backwards from [Operations](./docs/EN/Operations.md#watch-mode-and-health-states) to [Quick Start](./docs/EN/Quick_Start_and_Markdown_Guide.md#next-steps) and forward to the MCP setup guide, exposing the full path.

---

## Quick Start

Requires Node.js `>= 22.5.0` with FTS5 support in `node:sqlite` (Node `22.23.2+` or `26.5.0+` recommended). An experimental `node:sqlite` warning is informational when the command exits with `0`.

### 1. Install and initialize

```bash
npm install -g @daogee/mdgraph
mdgraph init --path "/absolute/path/to/project"
```

`init` creates a trackable `.mdgraph/config.json`, adds `.gitignore` rules for local database artifacts, and builds the initial SQLite graph.

### 2. Verify and run your first query

```bash
mdgraph status --freshness --path "/absolute/path/to/project"
mdgraph search --path "/absolute/path/to/project" "heading, entity, or error code"
mdgraph context --path "/absolute/path/to/project" "describe your coding task"
```

After editing Markdown, rerun `mdgraph index --path "/absolute/path/to/project"` for hash-based incremental sync. Learn how to author front matter, headings, links, and inline code for clean graph extraction in [Quick Start and Markdown Guide](./docs/EN/Quick_Start_and_Markdown_Guide.md).

---

## Connect Your Coding Agent (MCP)

Register the stdio MCP server in Claude Code, Cursor, Copilot Chat, Codex CLI, or any generic MCP client (full guide in [Agent Integration](./docs/EN/Agent_Integration.md)):

```json
{
  "mcpServers": {
    "mdgraph": {
      "type": "stdio",
      "command": "mdgraph",
      "args": ["serve", "--mcp", "--path", "/absolute/path/to/project"]
    }
  }
}
```

`serve --mcp` indexes on startup and watches Markdown changes automatically. Confirm your host sees these five tools:

| MCP tool | CLI equivalent | Purpose |
|---|---|---|
| `mdgraph_status` | `status` | Check index readiness, freshness, and integrated watcher health |
| `mdgraph_context` | `context` | Primary task-start brief packed within a character budget |
| `mdgraph_search` | `search` | Locate documents, headings, entities, commands, or error codes |
| `mdgraph_node` | `node` | Inspect a node, Knowledge Card, or multi-hop graph neighborhood |
| `mdgraph_trace` | `trace` | Trace an explainable relationship path between two nodes |

Reusable instruction templates, host examples, and the `wiki-authoring` skill live in [agent-pack](./agent-pack/README.md).

---

## Documentation Map

Browse the full [Documentation Index](./docs/EN/README.md):

| Topic | Guide |
|---|---|
| Installation, 5-minute quick start, and Markdown authoring conventions | [Quick Start and Markdown Guide](./docs/EN/Quick_Start_and_Markdown_Guide.md) |
| MCP setup, host notes, workflows, and debugging | [Agent Integration](./docs/EN/Agent_Integration.md) |
| Complete CLI flags, MCP parameters, and `.mdgraph/config.json` | [CLI and Config Reference](./docs/EN/CLI_and_Config_Reference.md) |
| Search channels, CJK n-grams, Ollama vectors, MMR, and Knowledge Cards | [Retrieval and Context](./docs/EN/Retrieval_and_Context.md) |
| `doctor` audits, structured `query`, derived edges, and Wiki maintenance | [Governance and Wiki Workflow](./docs/EN/Governance_and_Wiki.md) |
| Incremental sync, parse cache, watch recovery, and root boundaries | [Operations](./docs/EN/Operations.md) |
| Pipeline architecture, SQLite schema, JSON examples, and contracts | [Architecture and Public Contracts](./docs/EN/Architecture_and_Contracts.md) |
| Evaluation sets, regression baselines, and release checklist | [Evaluation and Release](./docs/EN/Evaluation_and_Release.md) |

---

## Development and License

```bash
npm install
npm run docs:check
npm run typecheck
npm test
npm run build
```

Read [CONTRIBUTING.md](./CONTRIBUTING.md) before opening a PR and [SECURITY.md](./SECURITY.md) for security reports. Licensed under [MIT](./LICENSE).
