---
title: Agent Integration
type: guide
status: active
implements:
  - src/mcp/server.ts
  - src/mcp/tools.ts
source_refs:
  - src/query/context-builder.ts
---

# Agent Integration

MDGraph exposes a compact, five-tool stdio MCP server for coding agents. Host setup stays minimal: every client launches the same MCP server and instructs the agent to consult MDGraph before manually reading across Markdown trees.

## Core Usage Rules

Treat MDGraph as an **explicit documentation context layer**, not hidden memory and not a source-code AST index:

1. Check `mdgraph_status` when index availability or freshness is unclear.
2. Use `mdgraph_context` first for cross-document questions (architecture, ADRs, runbooks, APIs, incidents, source references, or feature chains). Pass `knownFiles` when paths are already known, and `maxChars` when host token budgets are tight.
3. Use `mdgraph_search` for fast keyword, entity, path, command, config key, API route, or error-code lookups.
4. Use `mdgraph_node` for a known document, section anchor, entity, source path, or graph ID (pass `direction`, `depth`, and `limit` for multi-hop traversal).
5. Use `mdgraph_trace` to explain how two known nodes connect across the graph.
6. Fall back to raw file reads only when the index is unavailable, returned context is insufficient, exact neighboring prose is required, or the user explicitly asks for file-level inspection.

> **Freshness banners**: When the index is `stale` or `unknown`, query tools prepend `⚠️ MDGraph freshness warning` and include `freshness` in `structuredContent`. Treat this as a targeted prompt to refresh the index or read the modified files directly—not as an MCP server crash.

---

## MCP Configuration

### 1. Install and initialize

Install the CLI globally (or run `dist/bin/mdgraph.js` from a source checkout):

```bash
npm install -g @daogee/mdgraph
```

Initialize the target repository once before connecting an agent:

```bash
mdgraph init --path "/absolute/path/to/project" --docs "docs/**/*.md" "README.md"
```

### 2. Register the stdio MCP server

Add this configuration to your MCP host (replace `/absolute/path/to/project` with your repository path):

```json
{
  "mcpServers": {
    "mdgraph": {
      "type": "stdio",
      "command": "mdgraph",
      "args": [
        "serve",
        "--mcp",
        "--path",
        "/absolute/path/to/project"
      ]
    }
  }
}
```

- If your host does not inherit your shell `PATH`, replace `"mdgraph"` with the absolute binary path from `which mdgraph` (macOS/Linux) or `where mdgraph` (Windows).
- `serve --mcp` indexes on startup and watches Markdown changes by default to keep the graph current.

#### Optional: two-process or read-only serving

When supervising the watcher separately or serving a read-only workspace, split into two processes:

```bash
# Process 1: continuous indexing
mdgraph watch --path "/absolute/path/to/project"

# Process 2: read-only MCP queries (reads committed private snapshots)
mdgraph serve --mcp --no-watch --path "/absolute/path/to/project"
```

A read-only archive can also run `serve --mcp --no-watch` on its own. See [Operations](Operations.md#read-only-mcp-and-root-boundaries) for snapshot storage details.

### 3. Verify the five MCP tools

Reload the server in your host and confirm these five tools appear (full parameter schemas in [CLI and Config Reference](CLI_and_Config_Reference.md#mcp-tools-and-arguments)):

| MCP tool | CLI equivalent | Purpose |
|---|---|---|
| `mdgraph_status` | `status` | Check index readiness, freshness, and integrated watcher health |
| `mdgraph_context` | `context` | Primary task-start brief packed within a character budget |
| `mdgraph_search` | `search` | Ranked keyword, entity, path, command, or error-code discovery |
| `mdgraph_node` | `node` | Inspect node details, Knowledge Card, and optional multi-hop traversal |
| `mdgraph_trace` | `trace` | Bounded relationship path between two nodes with provenance |

---

## Shared Agent Instructions

Add these rules to your project instructions or agent rules (also packaged in [`agent-pack/mdgraph-agent-instructions.md`](../../agent-pack/mdgraph-agent-instructions.md)):

```text
Use MDGraph before reading multiple Markdown files manually.

- Start with mdgraph_status if index availability is unclear.
- Use mdgraph_context for cross-document design, ADR, runbook, API, incident, source-ref, or feature-chain questions. Include knownFiles and maxChars when the host supports MCP arguments.
- Use mdgraph_search for quick keyword/entity/path lookup.
- Use mdgraph_node for known document paths, section anchors, entities, source paths, or graph ids.
- Use mdgraph_trace for relationship questions between two known documents, entities, or source references.
- Prefer returned context when it includes enough content, reasons, provenance, source refs, and risk notes.
- Fall back to normal file reads when MDGraph is inactive, stale for the task, too sparse, or when exact source text is required.

Do not treat MDGraph as hidden memory, a source AST index, or an authority beyond the indexed Markdown corpus.
```

---

## Host Setup Notes

Each host runs the exact same stdio server; only config placement differs (see [`agent-pack/host-examples.md`](../../agent-pack/host-examples.md)):

| Host | Config & instruction placement | Fallback guidance |
|---|---|---|
| **Claude Code** | Project/user MCP config + `CLAUDE.md` | If `mdgraph_status` is inactive, use normal file tools unless asked to index |
| **Cursor** | Cursor MCP settings + project Rules | Use MDGraph for docs context; inspect implementation via editor search/source reads |
| **Copilot Chat** | Host MCP settings + `.github/copilot-instructions.md` | If MCP is unavailable, run `mdgraph` CLI only when requested by the user |
| **Codex CLI** | Codex MCP config + `AGENTS.md` | Query MDGraph before broad doc reads; fall back to shell/file tools if unindexed |
| **Generic MCP client** | Standard `mcpServers` JSON + instruction block above | Treat results as provenance-backed documentation evidence, not code execution proof |

---

## Recommended Workflows

### 1. Task-start documentation brief

1. Run MCP with default `serve --mcp` for live freshness.
2. Call `mdgraph_status` if availability is uncertain.
3. Call `mdgraph_context` with the task description, any `knownFiles` (paths, `path#anchor`, or source files), optional `preferType` (e.g. `"runbook"`), and `maxChars` if the budget is tight.
4. For partial items (`truncated: true`), follow `lines` or `anchor` for a targeted raw read.

### 2. Impact discovery from a source file

Before changing a source file, find every manual or guide tied to it:

- MCP: `mdgraph_node` with `{"query": "src/example.ts", "direction": "in", "depth": 2}`
- CLI: `mdgraph node "src/example.ts" --direction in --depth 2`

Hop 1 reveals manuals referencing the file; hop 2 reveals guides linking to those manuals or specific sections, preserving edge kinds and provenance at every hop.

### 3. Relationship tracing

1. Locate ambiguous endpoints with `mdgraph_search`.
2. Run `mdgraph_trace` between the resolved nodes.
3. Call `mdgraph_context` if you need surrounding prose for any step on the path.

### 4. Documentation health & Wiki maintenance

`doctor` and `wiki` workflows run via the CLI so the MCP surface remains strictly five retrieval tools. See [Governance and Wiki Workflow](Governance_and_Wiki.md).

---

## Troubleshooting & Current Limits

- **Diagnosing MCP bridge vs. server errors**: If a host fails before returning a tool result, retry `mdgraph_status` once. To inspect server-side JSON-RPC boundaries, launch with `MDGRAPH_MCP_DEBUG=1` and check `stderr` for `initialize`, transport, and `tools/call` traces.
- **Root scoping**: The server binds to the realpath of `--path`; `initialize` roots and per-call `projectPath` values must stay inside that bound root. Symlinks pointing outside do not grant cross-project access.
- **Lightweight freshness vs. deep checks**: `mdgraph_status` runs a lightweight path/mtime check. Run `mdgraph doctor --json` for full content-hash audits, dead links, stale `source_refs`, and lifecycle warnings.
- **Deterministic auto mode**: When `limit` or `maxChars` is omitted, `mdgraph_search` and `mdgraph_context` pick bounded defaults based on query length, index size, and `knownFiles`; host-level token budgets remain the client's responsibility.
