---
title: 快速上手与 Markdown 文档规范
type: guide
status: active
defines:
  - 快速上手指南
  - Markdown文档规范
source_refs:
  - src/bin/mdgraph.ts
  - src/parser/frontmatter.ts
  - src/extraction/graph-builder.ts
  - src/extraction/entity-extractor.ts
---

# 快速上手与 Markdown 文档规范

这份指南分为两部分：前半部分带你在五分钟内完成安装、建库与首次查询；后半部分说明如何通过前置元数据（Front matter）、链接和正文写法，让 MDGraph 从你的 Markdown 文档中准确提取图谱关系。

## 运行环境与安装

MDGraph 本地运行，不依赖云服务、大语言模型或外部向量库，但要求本机 Node.js 满足以下条件：

- Node.js 版本 `>= 22.5.0`。
- 内置 `node:sqlite` 模块必须包含 **FTS5** 全文检索支持（部分早期的 22.5.0 / 22.13.0 标准发行版默认未开启 FTS5，推荐使用 Node `22.23.2+` 或 `26.5.0+`）。

全局安装并确认命令可用：

```bash
npm install -g @daogee/mdgraph
mdgraph --version
```

> 命令成功退出时，Node.js 打印的 `node:sqlite` 实验性警告属于正常信息提示，无需处理。

---

## 五分钟跑通首次索引与查询

### 1. 初始化项目

将 `/path/to/project` 替换为你的项目根目录（路径含空格时保留引号）：

```bash
mdgraph init --path "/path/to/project"
```

这条命令会完成三件事：
1. 生成 `.mdgraph/config.json`（可提交到 Git 与团队共享）。
2. 在根 `.gitignore` 中追加规则，忽略本地 `.mdgraph/graph.db` 等运行产物。
3. 扫描项目内的 `.md` 文件并建立初始 SQLite 图谱索引（若只需生成配置暂不建库，可加 `--no-index`）。

如果文档只放在特定目录，可以在初始化时指定范围，或之后修改 `.mdgraph/config.json` 中的 `docs.include`：

```bash
mdgraph init --path "/path/to/project" --docs "docs/**/*.md" "README.md"
```

### 2. 检查索引状态

```bash
mdgraph status --freshness --path "/path/to/project"
```

确认输出满足以下两点：
- 文档计数（`Documents`）大于 `0`。
- 新鲜度状态为 `fresh`。

若文档数为 `0`，通常是因为目标文件被 `.gitignore`、`docs.exclude` 或默认规则过滤掉了。调整 `.mdgraph/config.json` 后运行 `mdgraph index --path "/path/to/project"` 重新扫描即可。

### 3. 按场景选择查询命令

索引就绪后，根据你的问题类型选择对应命令：

| 命令 | 适用场景 | 示例 |
|---|---|---|
| `context` | 跨文档任务检索，在字符预算内打包相关章节与关系路径（编码代理首选） | `mdgraph context --path "/path/to/project" "登录超时重试策略"` |
| `search` | 按关键词、实体名、配置项或错误码快速定位文档位置 | `mdgraph search --path "/path/to/project" "AUTH_RETRY_LIMIT"` |
| `node` | 查看已知文档、章节、实体或源码文件的详情、知识卡片及上下游关联 | `mdgraph node --path "/path/to/project" "src/auth/session.ts" --direction in --depth 2` |
| `trace` | 追踪两个已知节点之间的关联路径与出处依据 | `mdgraph trace --path "/path/to/project" "ADR-001" "src/cache/redis.ts"` |

### 4. 保持图谱更新

- **手动增量更新**：修改文档后运行 `mdgraph index --path "/path/to/project"`，MDGraph 会按文件哈希仅重算变更部分；需要强制全量重建并压缩数据库时加 `--full`。
- **编码代理自动更新**：通过 MCP 接入时，`mdgraph serve --mcp --path "/path/to/project"` 会在后台自动监听 Markdown 变动并保持索引最新（详细配置见 [Agent 集成指南](Agent_Integration.md)）。

---

## 写好能建图的 Markdown 文档

MDGraph 不要求修改已有文档才能使用——纯正文即可被全文检索。但如果你希望检索结果带出准确的设计依赖、生命周期提醒以及代码影响范围，建议按以下规范组织文档。

### 1. 用前置元数据声明文档身份与关系

在 Markdown 文件开头使用 YAML 前置元数据（Front matter）。下面是一个典型设计文档示例：

```yaml
---
id: auth-v2-design
title: 认证服务 v2 设计方案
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

所有支持的字段及其在图谱中的作用如下：

| 字段 | 类型 | 说明与默认值 | 生成的图谱信息 |
|---|---|---|---|
| `id` | 字符串 | 文档的逻辑标识；省略时以项目相对路径标识 | 用于稳定引用目标文档；冲突时按路径拆开并由 `doctor` 提示 |
| `title` | 字符串 | 文档标题；省略时依次取首个一级标题或文件名 | 用于节点展示、结构化查询及标题搜索 |
| `type` | 枚举 | 文档类型，默认 `other`。可选：`spec`、`design`、`adr`、`api`、`runbook`、`incident`、`meeting`、`guide`、`memory`、`other` | 供 `context --prefer-type` 优先召回指定类型（如排查故障优先看 `runbook`），并支持结构化过滤 |
| `status` | 字符串 | 生命周期状态，默认 `active`（常见如 `draft`、`accepted`、`deprecated`、`superseded`） | 被引用文档标记为废弃或已被取代时，`doctor` 会告警，上下文结果会附加风险提醒 |
| `trust_tier` | 枚举 | 可信等级，默认 `authored`。可选：`authored`、`generated`、`validated`、`external`、`untrusted` | 影响检索排序权重，低可信内容会在上下文结果中附带风险提示 |
| `tags` | 字符串或数组 | 自定义分类标签 | 供结构化查询 `tag:` 筛选 |
| `defines` | 字符串或数组 | 本文档权威定义的实体名称 | 为对应实体建立 `DEFINES` 边（置信度 1.0），且不受停用词过滤 |
| `depends_on` | 字符串或数组 | 依赖的早期决策、设计或实体 | 建立 `DEPENDS_ON` 边（优先匹配已索引文档，未命中时回退为实体节点） |
| `supersedes` | 字符串或数组 | 本文档取代的旧文档或旧方案 | 建立 `SUPERSEDES` 边 |
| `deprecated_by` | 字符串或数组 | 取代本文档的新文档 | 建立 `DEPRECATED_BY` 边 |
| `implements` | 字符串或数组 | 本文档直接对应的实现源码路径（相对项目根目录） | 关联 `SourceRef` 节点并建立 `IMPLEMENTS` 边 |
| `source_refs` | 字符串或数组 | 本文档涉及的源码、脚本或配置文件路径 | 关联 `SourceRef` 节点并建立 `REFERENCES_SOURCE` 边 |

> 如果想从某个代码文件反查“哪些文档提到了它”，`implements` 和 `source_refs` 是最直接的桥梁。使用 POSIX 风格的相对路径（如 `src/indexer.ts`），不要写绝对路径或反斜杠。

### 2. 用标题与链接织成文档网络

- **标题即检索单元**：MDGraph 按任意层级的 Markdown 标题切分章节（`section`），直到下一个标题为止。链接、实体和检索高亮都会精确落到所在章节，并记录起止行号与锚点（`#anchor`）。尽量让每个章节聚焦一个明确主题，避免把无关内容全堆在一个大标题下。
- **优先使用相对链接或 WikiLink**：
  - 标准 Markdown 链接：`[运维手册](../runbooks/auth-retry.md#恢复步骤)`
  - WikiLink：`[[auth-retry]]`、`[[auth-retry#恢复步骤|重试恢复]]`

  两者都会生成 `LINKS_TO` 图关系（置信度 0.9）。图扩展不仅能顺着链接向下找关联文档，也能反向追溯“谁链接了当前文档”。
- **消除同名文件歧义**：当项目里有多个同名文件（如不同目录下的 `README.md`，或同时存在 `guide.md` 与 `guide.mdx`）时，链接和前置元数据尽量写出带扩展名的项目相对路径（如 `docs/auth/README.md`），避免引用落入歧义状态。

### 3. 让关键概念自动成为图节点

MDGraph 采用确定性、高精度优先的规则抽取实体，不会把普通中英文散文随便提升为图节点。你可以通过以下写法让关键概念稳定入图：

| 写法 | 识别效果 | 示例 |
|---|---|---|
| 前置元数据 `defines` | 确定性 **定义（`DEFINES`）**，权重最高 | `defines: [登录流程, RedisTimeoutError]` |
| `## Defines` 或 `## 定义` 小节 | 小节下的列表项识别为 **定义（`DEFINES`）** | `- \`CachePolicy\`: 缓存失效策略`<br>`- AuthService: 认证入口` |
| 技术样式的标题 | 标题本身像符号、路由或配置键时识别为 **定义** | `## GET /api/auth/login`、`## AuthService` |
| 独立行内代码 | 反引号内的完整符号、路由、错误码、命令、路径识别为 **引用（`REFERENCES`）** | `` `LoginFlow` ``、`` `验证登录()` ``、`` `ERR_TIMEOUT` `` |
| 正文与代码块 | 正文自动提取 API 路由、错误码与分段配置键；代码块提取声明名与类型引用 | `POST /接口/登录`、`AUTH_RETRY_LIMIT`、`登录.认证.重试`、`class TokenStore` |

> **中文文档建议**：普通中文句子里的名词默认不会直接抽成图实体。对于项目中重要的中文领域概念（例如核心流程名、专用术语），建议放进前置元数据的 `defines`、写入 `## 定义` 小节，或在首次提到时用反引号包裹（如 `` `订单状态机` ``）。

---

## 新手常见问题排查

- **索引后显示 `Documents: 0`**
  检查 `.mdgraph/config.json` 中的 `docs.include` 与 `docs.exclude`，确认目标路径没有被根 `.gitignore` 忽略。如果需要索引 `.mdx` 文件，需同时开启 `index.parseMdx: true` 并确保 `docs.include` 包含 `**/*.mdx`。
- **执行提示 `sqlite_fts5_unavailable`**
  当前 Node.js 发行版内置的 `node:sqlite` 未包含 FTS5 扩展。请升级到较新的 Node 22（如 `22.23.2+`）或 Node 26+ 构建版本后再运行。
- **`node` 或 `trace` 提示文档名有歧义（`ambiguous_document`）**
  多份文档匹配了同一个标题或 `id`。用结果候选列表给出的完整项目相对路径（含 `.md` 扩展名与准确大小写，必要时加上 `#anchor`）重新查询即可。

---

## 下一步

- 需要接入 Claude Code、Cursor、Codex CLI 等编码代理：阅读 [Agent 集成指南](Agent_Integration.md)。
- 查看全部 CLI 命令、MCP 参数与 `.mdgraph/config.json` 配置项：阅读 [CLI 与配置参考](CLI_and_Config_Reference.md)。
- 想了解检索打分、CJK 匹配、Ollama 语义向量与上下文打包策略：阅读 [检索与上下文指南](Retrieval_and_Context.md)。
- 需要使用 `doctor` 体检、结构化查询或项目 Wiki 维护：阅读 [文档治理与 Wiki 工作流](Governance_and_Wiki.md)。
- 需要查看监听模式、缓存与故障恢复：阅读 [运行与故障处理](Operations.md)。
