---
title: 架构与公开契约
type: design
status: active
defines:
  - MDGraphArchitectureZH
  - MDGraphPublicContractsZH
implements:
  - src/indexer.ts
  - src/db/repositories.ts
  - src/query/context-builder.ts
  - src/wiki/wiki-plan.ts
  - src/wiki/wiki-status.ts
source_refs:
  - src/db/schema.sql
  - src/types.ts
  - src/bin/mdgraph.ts
  - src/mcp/tools.ts
  - src/export/graphjson.ts
  - src/analysis/doctor.ts
---

# 架构与公开契约

本文说明 MDGraph 的内部实现流水线、SQLite 数据模型、CLI/MCP 机器输出契约，以及自 `1.0.0` 起执行的稳定性与兼容边界。

---

## 核心流水线与模块映射

MDGraph 采用单向、确定性的处理流水线：

```text
扫描器 (scanner) → 解析器 (parser) → 抽取与链接解析 (extraction / resolution)
  → SQLite 存储 (db) → 查询引擎 (query) → CLI / MCP 对外接口
```

| 模块区域 | 源码路径 | 核心职责 |
|---|---|---|
| CLI 入口 | `src/bin/mdgraph.ts` | 注册并调度全部命令行子命令、参数解析与文本/JSON 输出格式化 |
| 配置管理 | `src/config/load-config.ts` | 默认配置、`.mdgraph/config.json` 初始化、`.gitignore` 保护与安全上限校验 |
| 文件扫描 | `src/scanner/file-scanner.ts`、`src/scanner/gitignore.ts` | 按 include/exclude glob、多级 `.gitignore` 与字节上限筛选候选 Markdown |
| 文档解析 | `src/parser/*` | 前置元数据解析、Markdown AST、标题切分、代码块、Markdown 链接与 WikiLink、本地解析缓存 |
| 实体与图构建 | `src/extraction/*` | 确定性实体抽取、多边类型映射与图记录组装 |
| 链接解析 | `src/resolution/*` | 将 Markdown 链接与 WikiLink 解析为已索引文档/章节，保留失效前候选以辅助排障 |
| 存储层 | `src/db/*` | `node:sqlite` 连接、Schema 校验、增量/全量事务替换、FTS5 检索与存储诊断 |
| 查询引擎 | `src/query/*` | RRF 检索排序、上下文打包与图扩展、动态知识卡片、多跳节点遍历、结构化查询与 `trace` |
| 语义向量 | `src/semantic/*` | Embedding provider 接口、`local-hash` 兼容实现、可选 Ollama 适配、Float32 BLOB 编解码 |
| 派生关系 | `src/relationships/derive-related.ts` | 门禁校验、质心过滤、独立证据检验与原子替换 `RELATED_TO` 边 |
| 健康诊断 | `src/analysis/*` | `doctor` 规则检查、Git 范围限定（`--changed` / `--since`）与新鲜度计算 |
| Wiki 工作流 | `src/wiki/*` | 确定性 `WikiPlan` 规划、页面写作简报、状态评估与只读校验 |
| 工程与互操作 | `src/diff/*`、`src/bundle/*`、`src/export/*`、`src/reporting/*` | Git Diff、私有快照 Bundle、GraphJSON/Mermaid/Docs-site/Source-bridge 导出、CI 报告 |
| 评估与基准 | `src/evaluation/*`、`src/benchmark/*` | Alpha/CJK 检索评估套件与 Agent 结构化对比记录聚合 |
| MCP 服务 | `src/mcp/*` | 基于换行分隔 JSON-RPC 的 stdio MCP 服务器、5 个工具处理器与根目录边界保护 |
| 文件监听 | `src/watcher/*` | 基于 chokidar 的防抖增量同步、配置热重载与进程内健康分类 |

---

## SQLite 数据模型

本地索引存放在 `.mdgraph/graph.db`（建表脚本为 [src/db/schema.sql](../../src/db/schema.sql)），开启 WAL 模式与外键级联删除：

| 表名 | 职责说明 |
|---|---|
| `schema_metadata` | 记录 `schema_version`（当前为 `1`）、MDGraph 版本、更新时间及 `current`/`legacy` 基线标志 |
| `schema_migrations` | 预留的 Schema 迁移审计表 |
| `documents` | 每篇 Markdown 一行，保存逻辑 ID、项目相对路径、标题、`type`、`status`、内容哈希、`trust_tier`、文件 `updated_at` 与元数据 |
| `sections` | 按标题边界切分的章节，记录锚点、标题层级、起止行号与原文（父子结构通过 `CONTAINS` 边还原，不重复存储） |
| `chunks` | 用于全文检索与打包的章节文本块 |
| `chunks_fts` | 基于 `chunks.rowid` 的外部内容 FTS5 虚表（`unicode61`），不重复存放原文；CJK n-gram 词元仅追加写入该索引表 |
| `chunk_vectors` | 可选的语义向量行，按 `chunk_id` 主键以紧凑 `Float32` BLOB 存储 |
| `entities` | 抽取或定义的实体（按规范化名称与类型唯一去重） |
| `source_refs` | 文档引用的源码、脚本或配置相对路径 |
| `edges` | 有向图关系边，记录 `from_id`、`to_id`、`kind`、`weight`、`confidence`、`provenance` 与可选元数据 |

> **Schema 兼容门禁**：打开已有库时若检测到高于当前支持版本的 `schema_version`，MDGraph 会立即拒绝打开并提示升级，避免静默降级破坏新版本数据；缺少 metadata 的早期数据库会自动标记为 `legacy`。

---

## 核心设计边界与权衡

- **检索与语义隔离**：`local-hash` 仅为历史兼容保留的词法哈希；真实语义依赖外部 Ollama 服务。一旦外部服务不可用、超时、未建完整向量或模型缺失，查询必须降级返回全文/实体/图结果并附带 `semanticDiagnostic`，不可把可用检索变成错误。
- **派生边与保留边**：`RELATED_TO` 只能由显式 `relationships derive` 生成，且排除在 `doctor` 孤立/弱链接检查外；`SAME_AS` 与 `CONTRADICTS` 为 `reserved` 状态，当前仅通过 `doctor` 发出文本或引用冲突告警，不向图中写边。
- **只读互操作原则**：`export graphjson` 仅导出结构化节点与边（不包含正文、文本块、向量与绝对项目根目录）；`import graphjson --verify` 仅做格式与哈希校验，不支持将外部图谱合并写回 `.mdgraph/graph.db`。
- **隐私与导出边界**：`bundle create` 仅生成本地私有排障快照（`.mdgraph/bundles/private/`），通过 `VACUUM INTO` 包含完整 `graph.db`（含章节与文本块正文）、配置与报告，不用于公开脱敏分发。

---

## CLI 与 MCP JSON 输出契约

以下约定当前版本的稳定顶层结构，嵌套图记录对应 [src/types.ts](../../src/types.ts) 中的公开类型定义。

### 1. `context --json` 与 `mdgraph_context`（典型返回样例）

```json
{
  "query": "ENOSPC",
  "maxChars": 28000,
  "usedChars": 1240,
  "packing": {
    "strategy": "mmr-style-document-round-robin"
  },
  "items": [
    {
      "nodeId": "sec:...",
      "documentId": "doc:...",
      "sectionId": "sec:...",
      "anchor": "watch-监听模式与健康状态",
      "path": "docs/ZH/Operations.md",
      "title": "运行与故障处理",
      "heading": "Watch 监听模式与健康状态",
      "lines": { "start": 56, "end": 78 },
      "reason": "FTS5 content match; RRF fusion (fts#1)",
      "matchedEntities": [],
      "sourceRefs": ["src/watcher/file-watcher.ts"],
      "riskNotes": [],
      "truncated": false,
      "content": "..."
    }
  ]
}
```

- **恢复与定位字段**：`nodeId`、`documentId`、`sectionId`、`anchor`、`lines` 与 `truncated` 保证代理可直接跳往 `node`、`trace` 或读取精准行号区间。`usedChars` 统计所有条目 `content` 与可选 `cardSummary` 的 UTF-16 字符总数（不计 JSON 字段名等结构开销）。
- **图扩展与偏好说明**：由图邻居引入的条目附带 `edgePath`（含每跳的 `fromId`、`fromLabel`、`edgeFromId`、`edgeToId`、`edgeKind`、`toId`、`toLabel`、`traversalDirection`、`confidence`、`provenance`）；通过 `--prefer-type` 提前的条目会在 `reason` 末尾标注 `preferred document type: <type>`。
- **可选字段**：启用 `--packing mmr` 时 `packing` 增加 `similarity`、`mmrLambda` 与 `redundancySkippedItems`；启用 `--debug` 增加 `debug` 对象统计种子数、遍历节点与每项 MMR 打分；语义降级时附带 `semanticDiagnostic`。

### 2. `search --json`

- 默认返回匹配结果数组，每项含 `document`、可选 `section`、`score`、`reason`、`content`、`matchedEntities` 与可选 `semantic`（`source`、`provider`、`model`、`confidence`）。
- 使用 `--explain` 时返回封装对象：`query`、`limit`、`queryMode`、`entityCandidates`、`ftsQuery`、`semanticEnabled`、`semanticActive`、`ranking`（含 `fusion`、`fusionK`、`channels`、`optionalReranker`）、`matchedEntities`、可选 `semanticDiagnostic` 及 `results`。非 explain 模式下如遇语义降级，诊断信息写入 `stderr` 以保持数组格式兼容。

### 3. `node --json` 与 `mdgraph_node`

```json
{
  "id": "doc:...",
  "label": "docs/ZH/Operations.md",
  "kind": "document",
  "data": { "...": "GraphDocument / GraphSection / GraphEntity / SourceRef" },
  "card": {
    "nodeId": "doc:...",
    "kind": "document",
    "label": "docs/ZH/Operations.md",
    "summary": "...",
    "definitions": [],
    "sourceRefs": [],
    "relatedDocuments": [],
    "evidence": [],
    "nextReads": []
  },
  "traversal": {
    "direction": "in",
    "depth": 2,
    "limit": 50,
    "truncated": false,
    "paths": []
  }
}
```

- `card` 默认总 JSON 字符上限为 `4,000`，字段中的引用可通过 `association` 标明 `direct | inherited | related`，以及 `originNodeId`、`viaNodeId`。`chunk` 节点不附带卡片。
- 指定 `--direction` / `--depth` / `--limit` 时附带 `traversal`，路径按跳数升序排列，经同文档其他章节续接时附带 `viaDocument`。
- 查询存在重名歧义或不存在时，返回 `{ "error": "ambiguous_document" | "ambiguous_section" | "not_found", "query": "...", "candidates": [...] }`。

### 4. `trace --json` 与 `export mermaid trace --json`

- `trace --json` 返回 `from`、`to`、`found`、`steps` 与可选 `message`；每条 `step` 包含两端节点标识、方向与边属性。端点有歧义时 `found: false` 并在 `message` 列出候选路径。
- `export mermaid trace` 在 `--json` 模式下返回 `format: "mdgraph-mermaid"`、`formatVersion: 1`、`diagramType: "trace"`、`found`、`diagram`、`trace`。

### 5. `index --json` 与 `status --json`

- `index --json` 返回 `files`、`changed`、`deleted`、`unchanged`、`skipped`、`skippedFiles`、`mode`（`full | incremental`）与 `counts`。
- `status --json` 未建库时返回 `{ indexed: false, projectRoot, database }`；已建库时直接返回 `counts`（`documents`、`sections`、`entities`、`sourceRefs`、`edges`、`chunks`、`vectors`）。
- 追加 `--freshness` 时变为 `{ counts, freshness }`；追加 `--storage` 时包含 `storage`（含 `database`、`objects`、`pathGroups`、`edgeKinds`、`highDegreeNodes`、`vectors`），两者可同时启用。

### 6. `doctor --json`

- **顶层字段**：`projectRoot`、`summary`、`staleIndex`、各类问题数组（`orphanDocs`、`deadLinks`、`staleSourceRefs`、`missingDefinitions`、`weaklyLinkedDocs`、`possibleContradictions`、`contentRisks`、`frontmatterDiagnostics`）、行动导向的 `warnings`（含 `code`、`severity`、`message`、`evidence`、`affectedNodes`、`remediation`）、`health`（`graph` 与 `storage` 汇总），以及在使用 `--changed` / `--since` 时附带的 `scope`（`mode`、`baseRef`、`changedPaths`、`deletedPaths`、`renamedPaths`、`untrackedPaths`、`globalHealthIncluded`）。
- 当存在重复文档 `id` 或歧义链接时，`summary.duplicateDocumentIdentities` 与 `summary.ambiguousReferences` 会包含正数计数，警告中携带冲突路径或 `retainedCandidatePaths`。
- `--strict` 在除 `documents` 与启发式提醒 `contentRisks` 外的任一 `summary` 计数 `> 0` 时返回非零退出码；`--fail-on <error|warn|info>` 在存在不低于指定级别警告时返回非零退出码（`content.risk` 默认级别为 `info`）。

### 7. 其他工作流命令 JSON 摘要

| 命令 | 关键顶层字段 | 说明 |
|---|---|---|
| `usage --json` | `projectRoot`、`commonOptions`、`workflows` | 不读写数据库 |
| `semantic status --json` | `projectRoot`、`state`、`enabled`、`provider`、`model`、`dimensions`、`endpointLocality`（可选）、`providerSupported`、`capability`、`runtimeStatus`、`indexed`、`chunks`、`vectors`、`vectorStorageFormat`、`indexedProviders`、`guidance` | `state` 为 `disabled \| not_indexed \| ready \| unsupported_provider \| needs_reindex` |
| `query --json`（实验） | `query`、`ast`、`execution`、`total`、`returned`、`truncated`、`items` | `execution.strategy` 为 `parameterized-sql` 或 `parameterized-hybrid-doctor` |
| `relationships derive --json`（实验） | `algorithmVersion`、`generatedAt`、`provider`、`model`、`dimensions`、`options`、`qualityGate`、`corpus`、`relationships`、`relationshipPairs`、`directedEdges`、`mutation` | 不满足门禁或在预算超限时在写库前报错 |
| `wiki plan --json`（实验） | `out`、`plan`（`format: "mdgraph-wiki-plan"`、`formatVersion: 2`、`wikiDir`、`graphHash`、`sourceHash`、`pages`、`suggestions`、`gaps`） | 兼容读取 v1 计划 |
| `wiki brief --json`（实验） | `format: "mdgraph-wiki-page-brief"`、`formatVersion: 1`、`page`、`maxChars`、`usedChars`、`sourceDocuments`、`supplementaryDocuments`、`sourceInspections`、`evidenceGaps`、`dependencyEvidence`、`contextItems`、`knowledgeCards`、`writingRequirements`、`suggestedNextQueries` | `usedChars` 只计入打包上下文与序列化的卡片 |
| `wiki status --json`（实验） | `format: "mdgraph-wiki-status"`、`formatVersion: 1`、`wikiDir`、`pages`（`current \| needs_update \| missing \| orphaned`、`changes`、`selectionChanges`、`evidenceState`）、`summary` | 只读 |
| `wiki verify --json`（实验） | `format: "mdgraph-wiki-verification"`、`formatVersion: 1`、`valid`、`scope: "maintenance-and-evidence"`、`contentReview: "not-evaluated"`、`errors`、`warnings`、`status` | `valid: false` 时非零退出 |
| `eval --json` | `querySet`、`limit`、`ranking`、`generatedAt`、`summary`、`cases` | 包含覆盖率与实际返回证据两套指标 |
| `diff --json` | `mode: "base_ref"`、`base`、`head`、`summary`、`documents`、`impact` | Base 索引在系统临时目录构建并自动清理 |
| `report --json` | `projectRoot`、`generatedAt`、`mdgraphVersion`、`indexed`、`schema`、`counts`、`storage`、`source`、`doctor`、`eval`、`bundle`、`diff`、`benchmark`、`trend` | 不保存隐藏历史报告 |
| `bundle create/verify --json` | `bundleDir`、`manifestPath`/`manifest`、`valid`、`errors`、`counts`、`freshness` | 仅支持 `private` profile；`valid: false` 非零退出 |
| `export graphjson --json` | `format: "mdgraph-graphjson"`、`formatVersion: 1`、`schemaVersion`、`mdgraphVersion`、`exportProfile: "structural"`、`graphHash`、`sourceHash`、`counts`、`exportedCounts`、`nodes`、`edges` | `counts.edges` 可能大于 `exportedCounts.edges`（因省略了 chunk 边） |
| `import graphjson --verify --json` | `valid`、`errors`、`warnings`、`format`、`formatVersion`、`schemaVersion`、`graphHash`、`counts`、`exportedCounts` | 无效时非零退出 |
| `export docs-site --json` | `format: "mdgraph-docsite-index"`、`formatVersion: 1`、`sourceFormat`、`graphHash`、`documents` | 仅输出站点适配数据 |
| `export source-bridge --json` | `format: "mdgraph-source-bridge"`、`formatVersion: 1`、`provider`、`status`（`ready \| unsupported`）、`reason`、`sourceRefs`、`matched`、`unmatched` | 只读外部 JSON 摘要 |

---

## 稳定性边界与 1.0 兼容基线

MDGraph 以 `1.0.0` 冻结接口作为兼容锚点，按以下标签管理全部对外接口：

- **`stable` / `stable-additive`**：既有必需字段、命令名、5 个 MCP 工具及 schema 语义保持兼容；允许向后兼容地追加可选字段、可选参数与非阻塞诊断信息。删除或重命名已记录字段属于破坏性变更。
- **`experimental`**：已可用且受测试保护，但不做跨大版本冻结承诺（涵盖：`query`、`relationships derive`、`wiki` 工作流、`semantic status`、`card`、CI `bundle`/`report`/`diff`/`source-bridge`、`src/index.ts` JS/TS helper 导出，以及 MCP 文本提示措辞）。
- **`reserved`**：如 `SAME_AS` 与 `CONTRADICTS` 边类型，仅保留名称定义。
- **`internal`**：SQLite 内部 `rowid`、FTS shadow 表、向量 BLOB 内部格式及私有 bundle 库内容，不提供外部兼容承诺。

### 契约清单（Ledger）

| 接口面 | 稳定性状态 | 说明 |
|---|---|---|
| 核心 CLI 命令集与 `--path`、`--json` | `stable` / `stable-additive` | `init`、`index`、`status`、`search`、`context`、`node`、`trace`、`eval`、`export`、`import graphjson --verify`、`diff`、`report`、`serve --mcp`、`watch`、`doctor`、`usage` |
| MCP 5 工具面与 `inputSchema` | `stable` | 工具名、顺序与 `additionalProperties: false` 冻结；`freshness`、`semanticDiagnostic`、`watchHealth`、`preferType`、`packingStrategy` 与节点遍历参数为 `stable-additive` |
| `.mdgraph/config.json` 与 `.mdgraph` 治理 | `stable` | 配置默认值与安全上限稳定；未知配置键安全忽略；新配置项必须带默认值 |
| 图记录模型与基础边类型 | `stable` | `src/types.ts` 中公开结构稳定；`RELATED_TO` 为 `experimental` 派生边 |
| `GraphJSON v1` 与 `Doctor` 警告格式 | `stable` | `formatVersion: 1` 校验规则及 `DoctorWarning`（`code`、`severity`、`message`、`evidence`、`affectedNodes`、`remediation`）稳定 |
| SQLite `schema_version` 门禁 | `stable` | 当前 `schemaVersion: 1`；拒绝未来版本 |
| `query`、`relationships derive`、`wiki`、`card` | `experimental` | `1.0` 冻结后新增，不改变默认检索排序、SQLite 表结构或 5 工具 MCP 表面 |
| `src/index.ts` 包入口导出 | `experimental` | ESM 入口与 `.d.ts` 随包提供，除显式冻结记录类型外 helper API 仍可能演进 |

### 兼容与退出码约定

- 校验失败（`wiki verify`、`bundle verify`、`import graphjson --verify`）、严格检查未通过（`doctor --strict` / `--fail-on`）及非法参数必须以非零状态码退出。
- 配置数值在加载时校验，外部 JSON 工件在读取前强制文件大小上限（50 MiB）并由对应命令校验结构。
