---
title: Evaluation and Release
type: guide
status: active
source_refs:
  - src/evaluation/retrieval-eval.ts
  - src/benchmark/benchmark.ts
  - scripts/release.mjs
  - scripts/smoke-pack.mjs
---

# Evaluation and Release

Guide to MDGraph's built-in retrieval evaluation (`eval`), repository regression baselines, agent A/B benchmarking, and the maintainer release checklist.

---

## Built-in Retrieval Evaluation (`mdgraph eval`)

`mdgraph eval` runs deterministic smoke checks against an indexed fixture corpus to verify expected documents, sections, entities, edge kinds, and `source_refs`:

```bash
# Run English fixture cases (default alpha set)
mdgraph eval --path "/path/to/project" --json

# Run CJK baseline cases (Chinese design/API/runbook/spec + Japanese design doc)
mdgraph eval --query-set cjk --path "/path/to/project" --json

# Test optional semantic search when vectors are indexed
mdgraph eval --query-mode semantic --path "/path/to/project" --json
```

> `mdgraph eval` does not index automatically; run `mdgraph index` first.

### Core Evaluation Scenarios

The `alpha` fixture (`createAlphaFixtureDocs`) exercises ten realistic cross-document questions:

1. How does a specific error code impact a user flow?
2. Which earlier decisions does a given design doc depend on?
3. Where is a specific API route defined and referenced?
4. Which runbooks or operational notes are affected by changing a config key?
5. Which documents have been superseded by newer designs?
6. Which design assumptions relate to an incident report?
7. Which documents correspond to a specific source file path?
8. Which documents mention the same entity without linking directly to each other?
9. Which design documents are missing `source_refs`?
10. What is the end-to-end documentation chain for a feature from requirements to implementation?

### Index vs. Returned-Evidence Metrics

- **Legacy coverage metrics** (`entityRecall`, `sourceRefRecall`, `edgeKindCoverage`, `passed`): Measure whether expected evidence exists in the graph index and trace paths.
- **Returned-evidence metrics** (`retrievedEntityRecall`, `retrievedSourceRefRecall`, `retrievedEdgeKindCoverage`, `retrievalEvidencePassed`): Measure strictly what `search`, `context`, and `trace` exposed to the caller; `contextIrrelevantRatio` reports the share of returned items outside expected docs.

---

## Repository Regression Baselines

Maintainers run focused capability suites that never write into the repository's `.mdgraph` index:

| Command | Guarded capability | Gate / recorded baseline |
|---|---|---|
| `npm run baseline:historical` | Historical snapshots (lexical synonym, legacy entities, round-robin redundancy, watch errors) | Preserved immutable comparison baseline |
| `npm run baseline:entity-extraction` | Source-aware Latin/CJK entity extraction | Precision `>= 0.90`, Recall `>= 0.80`, CJK Recall `>= 0.80`, zero known noise leakage |
| `npm run baseline:context-packing` | Opt-in true MMR context packing | Preserves `1.0` doc recall while sharply lowering pairwise Jaccard redundancy |
| `npm run baseline:structured-query` | Structured `query` correctness & SQL safety | All labeled queries pass; parameterized SQL & injection isolation verified |
| `npm run baseline:related-documents` | `relationships derive` gates | Precision `>= 0.90`, Recall `>= 0.80`, full provenance, deterministic replacement |
| `npm run baseline:knowledge-wiki` | Knowledge Cards & Wiki plan/brief output | Checks card JSON budgets, association tags, and next-read placement on orchard fixture |
| `npm run baseline:performance -- 100,500` | Synthetic corpus performance sampling | Measures full/incremental index and median query latencies at 100 and 500 docs |

---

## Agent A/B Benchmarking (`--benchmark`)

To quantify with- vs. without-MDGraph agent runs (file reads avoided, tool calls, token/char budgets, citation accuracy), pass structured run records to `report`:

```bash
mdgraph report --benchmark benchmark-runs.json --json --path "/path/to/project"
```

- **Input**: JSON array (or `{ runs: [...] }`) of `AgentRunRecord` objects containing `questionId`, `mode` (`with_mdgraph` | `without_mdgraph`), `toolCalls`, `directFileReads`, `textSearches`, `mdgraphCalls`, `finalCitations`, `rawFileFallback`, `latencyMs`, optional `tokenEstimate`/`characterBudget`, and `correct` (`true | false | "unknown"`).
- **Output**: Pairs records by `questionId` to compute `with_mdgraph - without_mdgraph` deltas and marks incomplete/duplicate pairs as `skipped`. Keep raw transcripts and private corpora outside the public repository.

---

## Release Checklist

Before cutting a release tag (`vX.Y.Z`) or publishing:

### 1. Metadata, Changelog & Docs

- Verify public package name `@daogee/mdgraph` and binary `mdgraph`.
- Align versions across `package.json`, both root fields in `package-lock.json`, and `server.json`.
- Promote relevant `Unreleased` notes in [CHANGELOG.md](../../CHANGELOG.md) to a dated version heading (used by GitHub Releases).
- Ensure English and Chinese documentation reflect all CLI, MCP, config, and experimental surface changes.

### 2. Local Command Gates

From the repository root:

```bash
npm run typecheck
npm run docs:check
npm run build
npm run test:run
npm run test:cli
npm run smoke:cli
npm run smoke:eval
npm run smoke:pack
npm run smoke:clean
npm run task:public-check
git diff --check
```

Run relevant regression baselines when changing retrieval, extraction, packing, query, wiki, or indexing performance (`baseline:historical`, `baseline:entity-extraction`, `baseline:context-packing`, `baseline:structured-query`, `baseline:related-documents`, `baseline:knowledge-wiki`, `baseline:performance`).

Run an end-to-end self-check on the repository itself:

```bash
node dist/bin/mdgraph.js index --json
node dist/bin/mdgraph.js doctor --strict --json
node dist/bin/mdgraph.js status --storage --json
node dist/bin/mdgraph.js diff --base HEAD --json
```

### 3. Packaging & Publishing

- Inspect `npm pack --dry-run --json`: verify `dist/`, `agent-pack/`, both READMEs, `CHANGELOG.md`, `LICENSE`, and allowlisted `docs/EN` + `docs/ZH` files are included; verify `docs/tasks/`, `.mdgraph/`, `.DS_Store`, and internal stage docs are excluded.
- Confirm full CI passes on Linux and Windows, macOS smoke CI passes, and maintainer smoke tests cover long-running `serve --mcp` and `watch` on target platforms.
- Push an annotated tag to trigger GitHub OIDC Trusted Publishing (npm, MCP Registry, and GitHub Release; prereleases use npm's `next` tag):
  ```bash
  git tag -a vX.Y.Z -m "MDGraph X.Y.Z"
  git push origin vX.Y.Z
  ```
  If a step fails mid-flight, use **Re-run failed jobs** on that tag's workflow run.
