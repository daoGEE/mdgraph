# MDGraph Evaluation Questions

These questions provide a reusable engineering smoke set for a realistic project documentation corpus. They test whether MDGraph returns the right documents, sections, entities, graph evidence, and context rather than treating a single ranking score as sufficient evidence.

The built-in CLI entry is:

```bash
mdgraph eval --json
mdgraph eval --path /path/to/project --json
mdgraph eval --query-set cjk --path /path/to/project --json
mdgraph eval --query-mode semantic --json
```

`mdgraph eval` runs the repository-owned `alpha` query set by default and reports pass/fail plus lightweight retrieval metrics. It also reports query mode, RRF channels, compatibility context packing, and optional semantic-provider status. `--query-set cjk` selects a small Chinese/Japanese retrieval baseline covered by lightweight CJK n-gram preprocessing. These are deterministic engineering checks, not a completed IR benchmark or real-agent A/B benchmark.

## Repository Regression Suites

Maintainers use focused, non-public suites in addition to `mdgraph eval`. Their names describe the capability they protect. None adds a value to the frozen `eval --query-set alpha | cjk` enum or writes the repository's `.mdgraph` index.

| Command | Capability protected | Recorded result / gate |
|---|---|---|
| `npm run baseline:historical` | Historical lexical-hash, entity, context, and watch-failure comparison snapshot | Keyword synonym Recall@5 `0.0000`; `local-hash` `0.5000`; historical entity precision/recall `0.5000 / 1.0000`; round-robin average pairwise Jaccard `0.3808` with three near-duplicate pairs. These values are intentionally immutable historical evidence. |
| `npm run baseline:entity-extraction` | Source-aware Latin/CJK entity extraction | Precision `1.0000`, recall `1.0000`, CJK recall `1.0000`, and zero known-noise leakage; gates are `>= 0.90`, `>= 0.80`, `>= 0.80`, and zero. |
| `npm run baseline:context-packing` | Opt-in true-MMR context packing | Expected-document recall remains `1.0000`; average pairwise Jaccard falls from `0.3808` to `0.1576` and near-duplicate pairs from three to zero, a `58.61%` redundancy reduction. |
| `npm run baseline:structured-query` | Structured-query correctness and safety | Four of four annotated governance queries correct; parameterized repository predicates and SQL-injection isolation pass. |
| `npm run baseline:related-documents` | Provider-gated related-document derivation | Precision `1.0000`, recall `1.0000`, complete provenance, and deterministic replacement; gates require precision `>= 0.90`, recall `>= 0.80`, complete provenance, and stable replacement. |

The provider integration fixture also maps four no-overlap semantic cases through a deterministic fake Ollama endpoint and reaches Recall@5 `1.0000`. This validates batching, vector persistence, async routing, RRF participation, diagnostics, and provider attribution; it does not predict the quality of an arbitrary live model.

Watcher tests cover startup/runtime `ENOSPC`, runtime `EMFILE`, startup `EACCES`, indexing failure, recovery, persistent in-process health, and explicit polling. See [Retrieval and Context](Retrieval_and_Context.md), [Operations](Operations.md), and [Structured Query and Relationships](Structured_Query_and_Relationships.md) for the user-facing behavior behind these suites.

1. Why does a specific error code affect a specific user flow?
2. Which older decisions does a given design document depend on?
3. Where is a specific API route defined and where is it referenced?
4. Which runbooks or operational notes are affected by changing a specific config key?
5. Which documents have been superseded by newer designs?
6. Which design assumptions are related to a specific incident report?
7. Which documents correspond to a specific source path?
8. Which documents mention the same entity but do not link to each other?
9. Which design documents are missing `source_refs`?
10. What is the complete documentation chain for a specific feature from requirement to implementation?

## Reference Corpus Expected Records

The repository test fixture `createAlphaFixtureDocs` defines a small reference corpus for these questions. These expected records are deterministic smoke expectations, not a completed real-agent A/B benchmark.

| ID | Query focus | Expected documents | Expected sections | Expected entities | Expected edges | Expected source refs |
|---|---|---|---|---|---|---|
| 1 | `RedisTimeoutError` impact on `LoginFlow` | `docs/redis-cache-design.md`, `docs/login-flow.md`, `docs/runbooks/auth-retry-runbook.md` | `Timeout Handling`, `Login Flow`, `Auth Retry Runbook` | `RedisTimeoutError`, `LoginFlow`, `AuthRetryRunbook` | `REFERENCES`, `DEPENDS_ON` | `src/cache/redis.ts`, `scripts/restart-auth.ps1` |
| 2 | Older decisions for `Auth v2 Design` | `docs/auth-v2-design.md`, `docs/adr/adr-001-cache-failure-policy.md`, `docs/redis-cache-design.md` | `Session Refresh`, `Decision`, `Timeout Handling` | `AuthService`, `CacheFailurePolicy`, `RedisTimeoutError` | `DEPENDS_ON`, `DEFINES` | `src/auth/AuthService.ts`, `src/cache/redis.ts` |
| 3 | Definition and references for `GET /api/auth/login` | `docs/api/login-api.md`, `docs/login-flow.md`, `docs/auth-v2-design.md` | `Login API`, `Login Flow`, `Session Refresh` | `GET /api/auth/login`, `AuthService`, `RedisTimeoutError` | `DEFINES`, `IMPLEMENTS`, `DEPENDS_ON` | `src/routes/auth.ts` |
| 4 | Operational impact of `AUTH_RETRY_LIMIT` | `docs/runbooks/auth-retry-runbook.md`, `docs/redis-cache-design.md`, `docs/login-flow.md` | `Auth Retry Runbook`, `Timeout Handling`, `Login Flow` | `AUTH_RETRY_LIMIT`, `AuthRetryRunbook`, `LoginFlow` | `REFERENCES`, `DEPENDS_ON` | `scripts/restart-auth.ps1` |
| 5 | Superseded design documents | `docs/auth-v2-design.md`, `docs/auth-v3-design.md` | `Session Refresh` in both auth design docs | `AuthService`, `AuthServiceV3` | `SUPERSEDES`, `DEPRECATED_BY` | `src/auth/AuthService.ts`, `src/auth/AuthServiceV3.ts` |
| 6 | Incident-related design assumptions | `docs/incidents/redis-timeout-incident.md`, `docs/redis-cache-design.md`, `docs/runbooks/auth-retry-runbook.md` | `Redis Timeout Incident`, `Timeout Handling`, `Auth Retry Runbook` | `RedisTimeoutError`, `LoginFlow`, `AuthRetryRunbook` | `DEPENDS_ON`, `REFERENCES` | `src/cache/redis.ts`, `scripts/restart-auth.ps1` |
| 7 | Documents for `src/routes/auth.ts` | `docs/api/login-api.md`, `docs/login-flow.md` | `Login API`, `Login Flow` | `GET /api/auth/login`, `LoginFlow` | `IMPLEMENTS`, `DEPENDS_ON` | `src/routes/auth.ts` |
| 8 | Same entity mentions without direct links | `docs/redis-cache-design.md`, `docs/incidents/redis-timeout-incident.md`, `docs/runbooks/auth-retry-runbook.md` | `Timeout Handling`, `Redis Timeout Incident`, `Auth Retry Runbook` | `RedisTimeoutError`, `LoginFlow` | `REFERENCES`, graph-neighbor expansion | `src/cache/redis.ts`, `scripts/restart-auth.ps1` |
| 9 | Designs missing `source_refs` | `docs/auth-v3-design.md` is expected to have `IMPLEMENTS`; no clean-corpus design is expected to have a stale source ref | `Session Refresh` | `AuthServiceV3` | `IMPLEMENTS` | `src/auth/AuthServiceV3.ts` |
| 10 | Requirement-to-implementation chain for login | `docs/login-flow.md`, `docs/api/login-api.md`, `docs/auth-v2-design.md`, `docs/redis-cache-design.md`, `docs/adr/adr-001-cache-failure-policy.md` | `Login Flow`, `Login API`, `Session Refresh`, `Timeout Handling`, `Decision` | `LoginFlow`, `GET /api/auth/login`, `AuthService`, `RedisTimeoutError`, `CacheFailurePolicy` | `DEPENDS_ON`, `IMPLEMENTS`, `DEFINES` | `src/routes/auth.ts`, `src/auth/AuthService.ts`, `src/cache/redis.ts` |

The machine-readable expected records live in `src/evaluation/retrieval-eval.ts` and are covered by `__tests__/evaluation.test.ts`.

## CJK Expected Records

The `cjk` query set is the built-in retrieval baseline for Chinese and Japanese Markdown. It uses expected records from the repository test fixture `createCjkFixtureDocs`, including Chinese design/API/runbook/spec documents and a Japanese design document. Its cases cover:

- Chinese spaced keyword queries such as `登录流程 缓存超时 认证重试`.
- Continuous Chinese natural-language phrasing such as `缓存超时影响登录流程的处理`, covered by the lightweight CJK n-gram preprocessing baseline.
- Mixed Latin/CJK queries for config keys, API routes, source refs, and Japanese symbols.

This query set should be used to compare future CJK tokenizer, RRF/MMR, or reranking changes against the current baseline without making remote models mandatory for indexing or search.

## Measurement Notes

For each question, compare agent behavior with and without MDGraph attached:

- Whether the final answer cites the correct documents.
- Number of direct file reads or text searches avoided.
- Whether the answer includes an explainable graph path.
- Whether the context returned by MDGraph is sufficient without follow-up file inspection.
- Time and tool-call count for the full agent run.
- `mdgraph eval` metrics: top-K document recall, expected-section recall, context precision, trace success, latency, returned character count, budget fit, fanout, context diversity, reason coverage, and ranking reason coverage.
- `mdgraph eval` ranking report: query mode, RRF search fusion channels, compatibility context packing strategy, optional reranker status, and semantic-active case count. Use the focused context regression suite to compare opt-in true MMR against the current deterministic default, recording the code version and character budget.

Use `mdgraph report --benchmark benchmark-runs.json --json` for A/B reporting on these questions. It consumes structured run records and reports aggregate deltas; full transcripts should remain outside public docs.

## Returned evidence and compatibility metrics

The legacy `entityRecall`, `sourceRefRecall`, and `edgeKindCoverage` metrics measure existence in the index (and trace for edge kinds). Their meaning and the legacy `passed` result remain unchanged. They do not establish that a query returned the evidence.

Use `retrievedEntityRecall`, `retrievedSourceRefRecall`, and `retrievedEdgeKindCoverage` to measure evidence exposed by search, context, and the requested trace. `observed.retrievedEntities`, `retrievedSourceRefs`, and `retrievedEdgeKinds` identify that evidence. `retrievalEvidencePassed` requires both the legacy checks and complete returned-evidence coverage. `contextIrrelevantRatio` measures the fraction of returned context items outside the expected document set; an empty result has ratio zero but cannot establish recall.

## Fixed-corpus and held-out query checks

For retrieval changes, freeze the source revision or file hashes, index scope, question set, and character budget. Compare returned path-specific evidence against both the original baseline and the latest accepted version, retaining raw MCP responses outside public release artifacts. Separate target-section candidate recall from evidence retained after packing.

Freeze new questions before implementation and use them only for validation. Report their provenance: source-derived, maintainer-authored questions do not establish independent-user effectiveness. Preserve literal scores; any accepted equivalent wording must be declared explicitly. Report per-evidence gains and losses as well as aggregate complete-question counts. The fixed-set evidence score does not measure final model-answer accuracy.

## Reproducible performance samples

Run `npm run baseline:performance -- 100,500` after installing dependencies. The script creates independent synthetic document corpora, indexes local-hash vectors, modifies one document, and measures full/incremental indexing plus card, context, and semantic-query latency. Query values are medians of five samples following one warmup. Memory values are process heap/RSS after the operations, not peak allocation. The JSON includes runtime, platform, corpus sizes, counts, and retained fixture paths. These measurements are reproducible engineering samples, not real-agent effectiveness or large-production performance claims.

## Knowledge/Wiki output baseline

Run `npm run baseline:knowledge-wiki` for a deterministic orchard-project fixture. It reports Card JSON characters, references lacking ownership labels, and the rank of a known file in next-read entries. A null rank means the output has no matching next-read entry; it does not mean search failed. The plan/brief output checks project-neutral planning and evidence routing. This is an output-behavior comparison, not a measured independent-agent completion-time or prose-quality improvement.
