---
title: 文档治理与 Wiki 工作流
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

# 文档治理与 Wiki 工作流

除日常检索外，MDGraph 提供四套独立的 CLI 治理与维护能力：`doctor` 健康体检、结构化文档 `query`（实验性）、语义关系派生 `relationships derive`（实验性）以及 `wiki` 规划与校验（实验性）。它们均不扩展 MCP 的 5 个工具面，也不会自动改写你的文档正文。

---

## `doctor` 文档健康体检

`mdgraph doctor` 用于发现文档库中的结构破损、生命周期冲突、前置元数据格式错误以及存储膨胀隐患。

### 常用检查方式

```bash
# 全量体检并输出 JSON
mdgraph doctor --json --path "/path/to/project"

# 仅检查当前 Git 工作区变动文档（含一跳关联文档），适合本地提交前自检
mdgraph doctor --changed --fail-on warn --path "/path/to/project"

# 检查自 main 分支以来的变动影响（适合 PR CI）
mdgraph doctor --since main --fail-on error --json --path "/path/to/project"
```

- `--fail-on <error|warn|info>`：当存在不低于指定严重级别的警告时返回非零退出码。
- `--strict`：旧版严格模式，只要 `summary` 中除 `documents` 外的任一计数大于 `0` 即返回非零退出码。
- `--changed` 与 `--since <ref>` 会在结果中输出 `scope` 范围元数据，仅对受影响文档及一跳图邻接文档报告图健康问题；当索引落后于磁盘文件时，会给出只读新鲜度警告，不会用过期状态误报。

### 重点检查项说明

- **链接与身份**：`link.dead`（失效链接）、`link.ambiguous`（存在重名或未消歧候选）、`link.non_posix_path`（反斜杠等非 POSIX 路径）、`document.duplicate_identity`（多份文档使用了相同 `id`）。
- **源码与实体**：`source_ref.missing`（前置元数据引用的源码路径已不存在）、`definition.missing` / `definition.duplicate`、`document.orphan`（无关联孤立文档）、`document.weakly_linked`。
- **生命周期与治理**：`document.deprecated_referenced` / `document.superseded_referenced`（仍在引用已废弃或已被取代的文档）、`graph.missing_decision_link`（设计/规格文档未关联决策或实现）。
- **解析与内容风险**：`document.parse_failed`、`front_matter.invalid_yaml` / `unclosed` / `invalid_field`、`tag.invalid_format`、`content.risk`（包含可疑注入文本、活跃 HTML/data URI 或隐藏控制字符）。
- **存储异常**：`storage.generated_path_indexed`（误索引了构建产物目录）、`storage.database_oversized`、`storage.fts_shadow_large`、`storage.high_degree_node`、`storage.vector_anomaly`。

---

## 结构化文档查询（实验性）

当你需要按元数据精确筛选或审计文档（而不是按语义相关度排序）时，使用 `mdgraph query`：

```bash
mdgraph query 'type:adr AND status:accepted' --json --path "/path/to/project"
mdgraph query 'type:adr AND edge.IMPLEMENTS ~ auth' --json --path "/path/to/project"
mdgraph query 'type:runbook AND health:dead_link ORDER BY updated DESC' --json --path "/path/to/project"
mdgraph query 'updated >= 2026-06-21 AND NOT status:draft LIMIT 25' --json --path "/path/to/project"
```

### 语法与支持字段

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

- `:` 是 `=` 的简写；关键字与字段名不区分大小写；包含空格的值需加引号。`AND` 优先级高于 `OR`，可用括号分组。
- `~` 和 `!~` 为大小写不敏感的子串匹配（`%` 与 `_` 视为普通字符，不是通配符）。日期接受 `YYYY-MM-DD` 或完整 ISO 时间戳。
- 输入上限：10,000 字符、256 个 token、64 个谓词、24 层嵌套、最多 3 个排序字段、`LIMIT 1..500`。

| 字段 | 含义 | 支持操作符 |
|---|---|---|
| `type` | 文档类型 | `=`, `!=`, `~`, `!~` |
| `status` | 生命周期状态 | `=`, `!=`, `~`, `!~` |
| `trust` / `trust_tier` | 可信等级 | `=`, `!=`, `~`, `!~` |
| `path`、`title` | 文档路径或标题 | `=`, `!=`, `~`, `!~` |
| `updated` / `updated_at` | 索引时记录的源文件修改时间（mtime） | `=`, `!=`, `<`, `<=`, `>`, `>=` |
| `indexed` / `indexed_at` | 入库时间 | `=`, `!=`, `<`, `<=`, `>`, `>=` |
| `tag` / `tags` | 前置元数据标签 | `=`, `!=`, `~`, `!~` |
| `edge` | 是否存在指定类型的出边 | `=`, `!=` |
| `edge.<KIND>` | 目标匹配 ID、路径、标题、锚点、实体或源码引用的指定出边 | `=`, `!=`, `~`, `!~` |
| `health` | `doctor` 判定的健康问题类型 | `=`, `!=` |

其中 `health` 支持：`dead_link`、`orphan`、`stale_source_ref`、`missing_definition`、`weakly_linked`、`possible_contradiction`、`content_risk`。包含 `health` 条件时要求索引处于 `fresh` 状态。支持排序字段：`path`、`title`、`type`、`status`、`trust`、`updated`、`indexed`。

> **安全边界**：所有查询值都经过词法与枚举白名单校验，并编译为参数化 SQL；不支持任意自定义前置元数据键、入边谓词、联表或原始 SQL 注入。

---

## 派生相关文档关系（实验性）

如果两篇文档在表达不同用语但语义高度相近、且作者没有显式互链，可以使用 `relationships derive` 基于向量索引派生低权重的对称 `RELATED_TO` 边：

```bash
# 1. 先完成全量真实语义向量索引
mdgraph index --full --semantic --path "/path/to/project"

# 2. 先试运行（dry-run）检查候选关系
mdgraph relationships derive --dry-run --json --path "/path/to/project"

# 3. 确认合理后再写入数据库
mdgraph relationships derive --threshold 0.86 --max-neighbors 3 --min-evidence 2 --json --path "/path/to/project"
```

### 运行门禁与生命周期

为防止误连，必须全部满足以下条件才能执行：
1. 索引处于 `fresh` 状态，且没有任何 Markdown 解析失败。
2. 已启用声明 `semantic-model` 能力的 provider（如 `ollama`，**拒绝 `local-hash`**），且所有文本块均具备一致的向量。
3. 相似度阈值 `threshold >= 0.75`（默认 `0.86`）、每文档互惠近邻数 `max-neighbors` 在 `1..10`（默认 `3`）、独立章节证据对 `min-evidence` 在 `2..4`（默认 `2`，单篇文档至少包含对应数量的文本块，同一块不重复计数）。
4. 工作量不超过安全上限（250,000 文档对、2,000,000 次章节比较或 100,000,000 次向量分量比较），超限会直接报错而不是静默截断。

- **隔离性**：生成的 `RELATED_TO` 边权重低（`weight: 2`），来源标为 `embedding_similarity`。它参与 `context` 扩展、`trace` 与结构化查询，但**不计入 `doctor` 的孤立/弱链接检查**（避免推断边掩盖缺失的人工维护链接）。
- **可丢弃与替换**：每次非 dry-run 执行都会原子替换旧的派生边；文档修改时会清除触及该文档的派生边，全量重建会清空整个派生层，需要时再重新运行派生即可。

---

## 项目 Wiki 规划与维护工作流（实验性）

MDGraph 的 `wiki` 命令集负责**确定性规划、组装写作材料与只读校验**，而 Wiki 正文始终由你或宿主编码代理撰写和维护，MDGraph 绝不自动生成或覆盖你的页面文字。

### 完整维护闭环

```bash
# 1. 生成初始 Wiki 计划（v2 格式）
mdgraph wiki plan --wiki-dir wiki --out .mdgraph/wiki-plan.json --path "/path/to/project"

# 2. 日常检查各页状态（只读：current / needs_update / missing / orphaned）
mdgraph wiki status wiki --plan .mdgraph/wiki-plan.json --json --path "/path/to/project"

# 3. 当项目文档变化后，基于旧计划生成新计划草案（保留人工修改与选定的来源）
mdgraph wiki plan --from .mdgraph/wiki-plan.json --out .mdgraph/wiki-plan.next.json --path "/path/to/project"

# 4. 逐页提取写作简报（含主来源文档、补充材料、待查源码清单、证据缺口与证据哈希）
mdgraph wiki brief architecture --plan .mdgraph/wiki-plan.next.json --json --path "/path/to/project"

# 5. 编写或更新页面正文后，执行只读校验（检查维护字段、相对链接与证据哈希是否过期）
mdgraph wiki verify wiki --plan .mdgraph/wiki-plan.next.json --json --path "/path/to/project"
```

### 页面维护前置元数据格式

每个 Wiki 页面顶部需保留以下维护字段（`source_docs` 和 `source_refs` 必须为非空项目相对路径数组，没有则写 `[]`）：

```yaml
---
wiki_id: architecture
evidence_hash: "<来自当前 wiki brief 的最新 evidenceHash>"
source_docs:
  - docs/ZH/Architecture_and_Contracts.md
source_refs:
  - src/indexer.ts
---
```

### 关键设计原则

- **增量保留人工决策**：`wiki plan --from` 不会篡改你已有页面的标题、目标、提纲与人工选定的来源；新发现的页面或文档会单独列在 `suggestions.pages` 与 `suggestions.sources` 中，供你审视采纳。迁移旧版 v1 计划时请显式传入 `--wiki-dir`。
- **局部依赖精确判断**：每个页面记录独立的 `dependencySnapshot` 与局部 `evidenceHash`，修改无关文档不会迫使所有 Wiki 页面全部重写。
- **校验范围边界**：`wiki verify` 检查的是计划结构、维护字段类型、来源路径可达性、证据哈希一致性以及 Wiki 内部相对链接（不通过时返回非零退出码）。`valid: true` 仅代表材料与引用一致，**不代表自然语言正文内容已经经过事实核查**，重要手册仍需人工或代理对照源码复核。
- **不自动删页**：多余或未出现在计划中的页面会标为 `orphaned` 提示人工评审，绝不自动删除。
- 仓库内也随包附带了可复用的代理技能与提示词模板：[agent-pack/skills/wiki-authoring/SKILL.md](../../agent-pack/skills/wiki-authoring/SKILL.md)。
