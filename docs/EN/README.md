# MDGraph Documentation

[简体中文](../ZH/README.md)

MDGraph is a local-first Markdown document graph built for AI coding workflows. It parses project Markdown into documents, sections, entities, source references, and explainable graph relationships stored in local SQLite—helping coding agents gather focused evidence instead of stuffing an entire docs directory into a prompt.

## How It Works

```mermaid
flowchart LR
    md["Project Markdown<br/>Front matter · Headings · Links · Code"] --> index["Deterministic Indexing<br/>Parse · Extract · Resolve"]
    index --> db["Local SQLite Graph<br/>.mdgraph/graph.db + FTS5"]
    db --> cli["CLI Workflows<br/>Query · Doctor · Diff · Wiki"]
    db --> mcp["MCP Server (5 Tools)<br/>Coding Agent Integration"]
```

- **Local-first and deterministic**: Core indexing and querying run locally without cloud APIs, LLMs, or external vector stores.
- **Explainable provenance**: Every result preserves file paths, line ranges, selection reasons, or graph traversal paths so agents can cite or inspect the exact source.

---

## Choose a Guide

### Getting Started & Daily Use

- [Quick Start and Markdown Guide](Quick_Start_and_Markdown_Guide.md) — Install, index, and run your first queries in 5 minutes, plus how to author front matter, headings, links, and code blocks for clean graph extraction.
- [Agent Integration](Agent_Integration.md) — Connect the stdio MCP server to Claude Code, Cursor, Copilot Chat, Codex CLI, or generic MCP hosts, with recommended workflows and troubleshooting.
- [CLI and Config Reference](CLI_and_Config_Reference.md) — Complete reference for all `1.3.1` CLI commands, flags, MCP tool schemas, and `.mdgraph/config.json` defaults and limits.

### Retrieval, Governance & Operations

- [Retrieval and Context](Retrieval_and_Context.md) — Hybrid search channels (FTS5 with CJK n-grams, exact entities, optional Ollama vectors), RRF fusion, context packing and MMR, node traversal, and Knowledge Cards.
- [Governance and Wiki Workflow](Governance_and_Wiki.md) — Health checks with `doctor`, structured metadata `query`, opt-in `relationships derive`, and deterministic project Wiki planning and verification.
- [Operations](Operations.md) — Incremental consistency, parse caching, watch mode and polling fallbacks, Ollama failure recovery, read-only MCP snapshots, and Node.js FTS5 requirements.

### Architecture, Contracts & Maintenance

- [Architecture and Public Contracts](Architecture_and_Contracts.md) — Pipeline module map, SQLite data model, JSON output contracts with real examples, and the `1.0` compatibility baseline.
- [Evaluation and Release](Evaluation_and_Release.md) — Built-in `eval` sets, repository regression baselines, agent benchmarking, and the maintainer release checklist.

> For installation overview and a live cross-document demo, start from the repository [README](../../README.md).
