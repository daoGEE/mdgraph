---
title: CLI 与配置参考
type: spec
status: active
defines:
  - MDGraphCLIReferenceZH
  - MDGraphConfigReferenceZH
source_refs:
  - src/bin/mdgraph.ts
  - src/config/load-config.ts
  - src/config/limits.ts
  - src/mcp/tools.ts
---

# CLI 与配置参考

本文汇总 MDGraph `1.3.1` 的全部命令行接口、MCP 工具参数以及 `.mdgraph/config.json` 配置项。

## 通用约定

- **项目路径**：所有与项目相关的命令都支持 `--path <path>`，默认使用当前工作目录（`process.cwd()`），无需在脚本或代理调用中切换目录。
- **机器输出**：数据类命令支持 `--json` 输出格式化 JSON；未指定时输出适合终端阅读的文本。
- **内置指引**：随时运行 `mdgraph help`、`mdgraph help <command>` 或 `mdgraph usage [--json]` 查看命令语法与常用工作流。

---

## CLI 命令总览

### 一、初始化、索引与运行监控

#### `mdgraph init`
创建 `.mdgraph/config.json`，更新根 `.gitignore` 保护本地产物，并默认构建初始索引。

| 选项 | 说明 |
|---|---|
| `--docs <glob...>` | 自定义纳入索引的 Markdown glob 模式（可传多个） |
| `--no-index` | 仅创建配置和忽略规则，跳过初始索引 |
| `--path <path>` | 目标项目根目录 |

#### `mdgraph index`
扫描并更新本地 SQLite 图谱索引（默认基于文件哈希做增量同步）。

| 选项 | 说明 |
|---|---|
| `--full` | 强制全量重新解析、重建索引并执行 SQLite `VACUUM` 压缩（会清除显式派生的 `RELATED_TO` 边） |
| `--semantic` | 为文本块生成本地语义向量（需配置启用或显式请求向量生成） |
| `--json` | 输出 JSON 格式的索引计数与跳过文件列表 |
| `--path <path>` | 目标项目根目录 |

#### `mdgraph status`
查看当前图谱索引计数、新鲜度或存储占用情况。

| 选项 | 说明 |
|---|---|
| `--freshness` | 检查磁盘文件与索引的同步状态（`fresh` / `stale` / `unknown`）及变更清单 |
| `--storage` | 输出 SQLite 页数、WAL 状态、各目录体积占比、边分布及向量统计 |
| `--json` | 输出结构化 JSON |
| `--path <path>` | 目标项目根目录 |

#### `mdgraph watch`
持续监听项目中的 Markdown 文件和配置文件变更，自动触发增量更新。

| 选项 | 说明 |
|---|---|
| `--semantic` | 在监听触发的增量更新中同步计算语义向量 |
| `--debounce <ms>` | 文件变更防抖延迟（毫秒） |
| `--poll` | 显式启用轮询模式替代系统原生文件事件（仅在 `ENOSPC`/`EMFILE` 等受限环境使用） |
| `--path <path>` | 目标项目根目录 |

#### `mdgraph serve`
启动标准输入输出（stdio）MCP 服务，默认自带文件监听保持索引最新。

| 选项 | 说明 |
|---|---|
| `--mcp` | 启用 stdio MCP 服务（当前唯一支持的模式，必传） |
| `--watch` | 监听文件变化自动更新索引（默认开启） |
| `--no-watch` | 关闭监听，以只读快照模式查询既有索引（支持只读目录或配合独立 `watch` 进程） |
| `--semantic` | 在后台监听更新时同步维护语义向量 |
| `--debounce <ms>` | 监听防抖延迟（毫秒） |
| `--watch-poll` | 显式以轮询模式运行内置监听器 |
| `--path <path>` | 绑定的项目根目录 |

---

### 二、检索与图谱浏览

#### `mdgraph search <query>`
组合全文（FTS5 + CJK n-gram）、精确实体与可选向量检索，返回按相关度融合排序的命中位置。

| 选项 | 说明 |
|---|---|
| `--limit <number>` | 最大返回结果数（默认读取 `search.defaultLimit`） |
| `--semantic` | 启用已索引的向量通道参与打分 |
| `--explain` | 返回查询解析过程、FTS 查询串、RRF 融合通道与实体命中详情 |
| `--json` | 输出结构化 JSON |
| `--path <path>` | 目标项目根目录 |

#### `mdgraph context <query>`
从检索命中出发，经有界图谱扩展并在字符预算内打包相关原文，是跨文档任务的首选入口。

| 选项 | 说明 |
|---|---|
| `--packing <strategy>` | 上下文打包策略：`mmr-style-document-round-robin`（默认）或 `mmr` |
| `--mmr-lambda <number>` | 真 MMR 相关性权重，范围 `0` 到 `1`（仅在配合 `--packing mmr` 时生效） |
| `--prefer-type <type>` | 优先排在首个直接命中位置的文档类型（如 `runbook`、`adr`、`design` 等 10 种类型） |
| `--debug` | 附加种子节点数、扩展边数、各条目的相关度/冗余惩罚分及截断统计 |
| `--json` | 输出结构化 JSON |
| `--path <path>` | 目标项目根目录 |

#### `mdgraph node <query>`
查询已知文档（标题、路径或 `id`）、章节（`path#anchor`）、实体、源码路径、文本块或图节点 ID，附带知识卡片（`card`），并支持多跳图遍历。

| 选项 | 说明 |
|---|---|
| `--direction <in\|out>` | 沿入边（谁引用了它）或出边（它引用了谁）展开；指定了遍历参数时默认 `in` |
| `--depth <number>` | 最大遍历跳数（正整数，默认 `1`） |
| `--limit <number>` | 最多返回的遍历路径数（正整数，默认 `50`） |
| `--json` | 输出结构化 JSON |
| `--path <path>` | 目标项目根目录 |

#### `mdgraph trace <from> <to>`
在两个已索引的文档、实体、源码引用或节点 ID 之间查找可解释的图关系路径。

| 选项 | 说明 |
|---|---|
| `--depth <number>` | 最大搜索深度（正整数，默认 `6`） |
| `--json` | 输出结构化 JSON |
| `--path <path>` | 目标项目根目录 |

---

### 三、治理、实验工作流与语义工具

#### `mdgraph doctor`
检查文档健康状况，包括死链、孤立文档、失效源码引用、重复 `id`、废弃文档引用、前置元数据语法错误与存储异常。

| 选项 | 说明 |
|---|---|
| `--strict` | 旧版严格门禁：只要 `summary` 中除 `documents` 外的任一问题计数大于 `0` 即返回非零退出码 |
| `--fail-on <severity>` | 按严重级别设置门禁：`error`、`warn` 或 `info`，存在不低于该级别的警告时返回非零退出码 |
| `--changed` | 仅检查 Git 工作区中有变动的 Markdown 文件及一跳关联文档（不可与 `--since` 同用） |
| `--since <ref>` | 仅检查自指定 Git 引用以来有变动的 Markdown 文件及一跳关联文档 |
| `--json` | 输出结构化 JSON |
| `--path <path>` | 目标项目根目录 |

#### `mdgraph query <expression>`（实验性）
使用有界结构化查询语言按元数据、标签、日期、出边或健康状态过滤文档，例如 `'type:adr AND status:accepted LIMIT 25'`。详见 [文档治理与 Wiki 工作流](Governance_and_Wiki.md#结构化文档查询实验性)。

| 选项 | 说明 |
|---|---|
| `--json` | 输出 AST、SQL 执行策略与匹配文档列表 |
| `--path <path>` | 目标项目根目录 |

#### `mdgraph semantic status`
检查当前配置的 embedding provider、向量存储格式、覆盖率与服务可用性。支持 `--json` 与 `--path <path>`。

#### `mdgraph relationships derive`（实验性）
基于完整的真实语义向量索引，经独立章节证据与互惠近邻校验后显式派生低权重 `RELATED_TO` 边。

| 选项 | 说明 |
|---|---|
| `--threshold <number>` | 独立文本块最小余弦相似度（`0.75` 到 `1`） |
| `--max-neighbors <number>` | 每篇文档最大互惠近邻数（`1` 到 `10`） |
| `--min-evidence <number>` | 成立关系所需的独立章节匹配对数（`2` 到 `4`） |
| `--dry-run` | 仅评估并返回候选结果，不写入数据库 |
| `--json` | 输出详细门禁与生成报告 |
| `--path <path>` | 目标项目根目录 |

#### `mdgraph wiki`（实验性）
确定性 Wiki 规划、证据简报、影响状态与只读维护检查工具组（不自动生成或覆盖正文）：

- `mdgraph wiki plan --out <file> [--from <file>] [--wiki-dir <dir>] [--json] [--path <path>]`
- `mdgraph wiki brief <page-id> --plan <file> [--max-chars <number>] [--json] [--path <path>]`
- `mdgraph wiki status <wiki-dir> --plan <file> [--json] [--path <path>]`
- `mdgraph wiki verify <wiki-dir> --plan <file> [--json] [--path <path>]`

---

### 四、CI、评估与互操作

| 命令 | 核心参数 | 用途 |
|---|---|---|
| `mdgraph eval` | `--query-set <alpha\|cjk>`、`--query-mode <auto\|keyword\|semantic>`、`--limit <n>`、`--json`、`--path <path>` | 在当前索引上运行内置检索评估用例 |
| `mdgraph diff` | `--base <ref>`（必传）、`--json`、`--path <path>` | 对比当前图谱与指定 Git 基准提交之间的文档变更及源码影响 |
| `mdgraph report` | `--eval`、`--bundle <dir>`、`--base <ref>`、`--benchmark <file>`、`--previous-report <file>`、`--json`、`--path <path>` | 生成聚合索引计数、健康度、Diff、评估或 Agent 对比基准的 CI 报告 |
| `mdgraph bundle create` | `--profile private`、`--json`、`--path <path>` | 在 `.mdgraph/bundles/private/` 下打包当前图谱快照与清单 |
| `mdgraph bundle verify <dir>` | `--json`、`--path <path>` | 校验私有 bundle 完整性及与当前工作区的新鲜度一致情况 |
| `mdgraph export graphjson` | `--json`、`--path <path>` | 导出确定性结构化 `mdgraph-graphjson`（不含正文、向量和绝对路径） |
| `mdgraph export mermaid trace <from> <to>` | `--depth <n>`、`--json`、`--path <path>` | 将 `trace` 结果渲染为 Mermaid 流程图 |
| `mdgraph export markdown-index` | `--path <path>` | 基于图谱导出 WikiLink 格式的 Markdown 索引视图 |
| `mdgraph export docs-site` | `--json`、`--path <path>` | 导出轻量文档站点索引数据（`mdgraph-docsite-index`） |
| `mdgraph export source-bridge` | `--provider json`、`--artifact <file>`、`--json`、`--path <path>` | 读取外部 JSON 源码摘要并与文档 `source_refs` 对照 |
| `mdgraph import graphjson <file>` | `--verify`（必传）、`--json` | 只读校验 GraphJSON 文件格式与哈希（不支持合并写回主库） |
| `mdgraph usage` | `--json`、`--path <path>` | 打印代理友好的常用工作流与示例 |

---

## MCP 工具与参数

MCP 服务暴露固定 5 个工具，输入严格校验（禁止传入未声明的属性）：

| 工具名 | 必填参数 | 可选参数 |
|---|---|---|
| `mdgraph_status` | 无 | `projectPath` |
| `mdgraph_search` | `query` | `limit`（正整数，上限 `500`）、`projectPath` |
| `mdgraph_context` | `query` | `knownFiles`（字符串数组）、`maxChars`（正整数，上限 `1000000`）、`packingStrategy`（`mmr-style-document-round-robin` \| `mmr`）、`preferType`（10 种文档类型枚举）、`projectPath` |
| `mdgraph_node` | `query` | `direction`（`in` \| `out`）、`depth`（正整数）、`limit`（正整数）、`projectPath` |
| `mdgraph_trace` | `from`, `to` | `depth`（正整数，上限 `24`）、`projectPath` |

---

## `.mdgraph/config.json` 配置参考

配置文件缺少某些字段时会自动合并默认值；未知字段当前会被安全忽略，不会导致既有配置报错。数值与路径边界属于安全限制，超出上限会在加载或校验阶段受限。

### 完整默认配置示例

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

### 字段与安全上限说明

| 配置键 | 默认值 | 允许上限 / 说明 |
|---|---|---|
| `docs.include` | `["**/*.md", "**/*.mdx"]` | 默认扫描模式（`.mdx` 仍受 `index.parseMdx` 开关控制） |
| `docs.exclude` | `[]` | 在内置排除规则之上叠加自定义排除 glob |
| `index.parseMdx` | `false` | 设为 `true` 时解析匹配到的 `.mdx` 文件 |
| `index.followGitignore` | `true` | 按目录层级遵循项目 `.gitignore` 规则 |
| `index.maxFileBytes` | `524288`（512 KiB） | 单文件最大字节数，上限 `50 MiB`（`52428800`），超限文件将被跳过并记入 `skippedFiles` |
| `search.defaultLimit` | `8` | 默认返回条数，上限 `500` |
| `search.maxDepth` | `2` | `context` 与 `trace` 边界上限参考值，最大深度限制 `24` |
| `search.maxContextChars` | `28000` | 上下文总字符预算上限，最高 `1000000` |
| `search.highFrequencyEntityThreshold` | `50` | 高频实体降噪阈值，上限 `1000000` |
| `entities.enabledKinds` | 8 类常见实体 | 可选包含 `symbol`、`api_route`、`error_code`、`config_key`、`file_path`、`command`、`package`、`concept`、`decision` |
| `entities.stopEntities` | 6 个常见泛词 | 抑制推断引用；作者在 `defines` 中显式声明的定义不受此列表限制 |
| `embedding.enabled` | `false` | 是否开启向量索引与检索 |
| `embedding.provider` | `"local-hash"` | `"local-hash"`（兼容词法哈希）或 `"ollama"`（本地语义模型） |
| `embedding.model` | `"mdgraph-local-hash-v1"` | 使用 Ollama 时填写如 `"nomic-embed-text"` |
| `embedding.dimensions` | `128` | 向量维度，上限 `16384`（使用 `nomic-embed-text` 通常设为 `768`） |
| `embedding.endpoint` | `"http://127.0.0.1:11434"` | 服务地址；拒绝在 URL 中内嵌用户名或密码；非回环地址会在 `semantic status` 中明确提示 |
| `embedding.timeoutMs` | `30000` | 覆盖响应头与完整响应体的超时毫秒数，上限 `600000` |
| `embedding.batchSize` | `16` | 单次向量请求批大小，上限 `1024` |

### 内置默认排除列表

无论 `docs.exclude` 是否留空，扫描器默认跳过以下目录模式：

- `**/node_modules/**`、`**/dist/**`、`**/build/**`、`**/coverage/**`
- `**/.git/**`、`**/.mdgraph/**`
- `**/.next/**`、`**/.turbo/**`、`**/.cache/**`
- `temp/**`、`**/temp/**`、`tmp/**`、`**/tmp/**`
