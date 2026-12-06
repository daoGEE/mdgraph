---
title: 评估、基线与发布
type: guide
status: active
source_refs:
  - src/evaluation/retrieval-eval.ts
  - src/benchmark/benchmark.ts
  - scripts/release.mjs
  - scripts/smoke-pack.mjs
---

# 评估、基线与发布

本文说明如何使用 MDGraph 内置的检索质量评估、仓库自动化基线套件、Agent 对比基准统计，以及维护者发布新版本时的完整检查清单。

---

## 内置评估（`mdgraph eval`）

`mdgraph eval` 用于在已建库的测试语料上做确定性冒烟检查，验证检索是否能返回预期的文档、章节、实体、关系边和源码引用：

```bash
# 运行英文参考用例（默认 alpha 用例集）
mdgraph eval --path "/path/to/project" --json

# 运行中日韩检索基线用例（覆盖中文设计与 API 手册及日文设计文档）
mdgraph eval --query-set cjk --path "/path/to/project" --json

# 在启用本地语义向量时测试混合检索模式
mdgraph eval --query-mode semantic --path "/path/to/project" --json
```

> `mdgraph eval` 不会自动触发索引，运行前需先对目标项目执行 `mdgraph index`。

### 核心评估问题场景

仓库内置的 `alpha` 用例集（`createAlphaFixtureDocs`）覆盖了编码代理在工程实践中常见的 10 类跨文档问题：

1. 某个特定错误码如何影响特定的用户流程？
2. 某份设计文档依赖了哪些早期架构决策？
3. 某个 API 路由在哪里定义，又在哪些文档中被引用？
4. 修改某个配置键会影响哪些运维手册？
5. 哪些旧设计文档已被新版本取代？
6. 与某份事故报告相关的底层设计假设有哪些？
7. 给定一个源码路径，有哪些对应文档描述了它？
8. 哪些文档提到了同一个核心实体但彼此尚未建立链接？
9. 哪些设计文档缺失 `source_refs` 源码关联？
10. 某项功能从需求到实现与运维的完整文档链是什么？

### 两类评估指标说明

- **索引覆盖指标**（`entityRecall`、`sourceRefRecall`、`edgeKindCoverage` 与 `passed`）：衡量预期证据是否存在于图谱索引及 `trace` 路径中。
- **实际返回证据指标**（`retrievedEntityRecall`、`retrievedSourceRefRecall`、`retrievedEdgeKindCoverage` 与 `retrievalEvidencePassed`）：严格统计本次 `search`、`context` 与 `trace` 输出中**真正暴露给调用方**的证据覆盖率；`contextIrrelevantRatio` 统计返回条目中非预期文档的占比（空结果占比为 0，但不代表召回达标）。

---

## 仓库自动化基线套件

除公开 `eval` 外，仓库维护了一组聚焦能力的离线回归验证脚本（均不污染当前项目的 `.mdgraph` 索引）：

| 命令 | 验证能力 | 门禁要求 |
|---|---|---|
| `npm run baseline:historical` | 历史快照对比（词法、旧实体规则、轮询冗余、监听故障） | 保留不可改写的历史对比基准（如无词面重叠同义词 Recall@5 为 0 / `local-hash` 为 0.5） |
| `npm run baseline:entity-extraction` | 中英文技术实体抽取 | Precision `>= 0.90`、Recall `>= 0.80`、CJK Recall `>= 0.80`、已知噪声泄漏为 `0` |
| `npm run baseline:context-packing` | 真 MMR 上下文打包降噪 | 保持预期文档召回 `1.0`，实测平均成对 Jaccard 冗余大幅下降且近重复对清零 |
| `npm run baseline:structured-query` | 结构化 `query` 语法与防注入 | 治理查询全对，参数化 SQL 与 SQL 注入隔离通过 |
| `npm run baseline:related-documents` | `relationships derive` 门禁 | Precision `>= 0.90`、Recall `>= 0.80`、来源完整且原子替换确定 |
| `npm run baseline:knowledge-wiki` | 知识卡片与 Wiki 规划/简报输出 | 在固定果园调度样例上检查卡片预算、归属标签与推荐阅读位置 |
| `npm run baseline:performance -- 100,500` | 合成语料性能采样 | 测量 100 与 500 篇规模下的全量/增量索引及各查询中位数耗时（含预热） |

---

## Agent 效果对比测量（`--benchmark`）

当你需要评估接入 MDGraph 前后编码代理的行为变化（减少的文件直接读取次数、工具调用次数、字符/Token 消耗及引用准确率）时，使用 `report --benchmark` 聚合结构化运行记录：

```bash
mdgraph report --benchmark benchmark-runs.json --json --path "/path/to/project"
```

- **输入格式**：JSON 数组（或包含 `runs` 数组的对象），每条 `AgentRunRecord` 记录一个 `questionId` 在 `with_mdgraph` 或 `without_mdgraph` 模式下的 `toolCalls`、`directFileReads`、`textSearches`、`mdgraphCalls`、`finalCitations`、`rawFileFallback`、`latencyMs`、可选 `tokenEstimate` / `characterBudget` 及 `correct`（`true | false | "unknown"`）。
- **聚合方式**：按 `questionId` 配对计算 `with_mdgraph - without_mdgraph` 差值；不完整或重复记录归入 `skipped`。完整对话日志与私有测试语料应保存在公开仓库之外。

---

## 版本发布检查清单

切发布标签（`vX.Y.Z`）或提交合并主干前，维护者应按以下顺序完成检查：

### 1. 代码、文档与契约核对

- 确认公开包名为 `@daogee/mdgraph`，可执行命令为 `mdgraph`。
- 同步对齐 `package.json`、`package-lock.json`（两个根版本字段）与 `server.json` 的版本号。
- 将 [CHANGELOG.md](../../CHANGELOG.md) 中的 `Unreleased` 条目归档为带日期的正式版本（GitHub Release 自动截取该段落）。
- 确认中英文文档已同步反映本次 CLI、MCP、配置项或契约变更，实验性功能标注准确。

### 2. 本地全量命令门禁

在仓库根目录依次执行：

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

涉及检索、抽取、上下文打包、结构化查询、Wiki 或索引性能变更时，按需执行对应回归基线（`baseline:historical`、`baseline:entity-extraction`、`baseline:context-packing`、`baseline:structured-query`、`baseline:related-documents`、`baseline:knowledge-wiki`、`baseline:performance`）。

并对当前仓库做一次端到端自检：

```bash
node dist/bin/mdgraph.js index --json
node dist/bin/mdgraph.js doctor --strict --json
node dist/bin/mdgraph.js status --storage --json
node dist/bin/mdgraph.js diff --base HEAD --json
```

### 3. 打包检验与多平台发布

- 运行 `npm pack --dry-run --json` 核查 tarball 内容：确认包含 `dist/`、`agent-pack/`、中英文 `README`、`CHANGELOG.md`、`LICENSE` 及 `docs/EN` / `docs/ZH` 允许列表文件；确认**不含** `docs/tasks/`、`.mdgraph/`、`.DS_Store` 或临时输出。
- 确认 Linux 与 Windows 完整 CI 通过，macOS smoke CI 通过；对于 CI 未覆盖的长运行能力（`serve --mcp` 与 `watch`），在目标操作系统上做一次人工冒烟验证。
- 推送带注释的 Git 标签：
  ```bash
  git tag -a vX.Y.Z -m "MDGraph X.Y.Z"
  git push origin vX.Y.Z
  ```
- 标签推送将触发 GitHub OIDC Trusted Publishing 自动依次发布 npm 包、MCP Registry 与 GitHub Release（预发布版本使用 npm `next` 标签）。如中途失败，在对应 Actions 运行页点击 **Re-run failed jobs** 即可复用已验证产物继续。
