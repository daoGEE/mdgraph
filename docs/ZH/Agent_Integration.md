---
title: Agent 集成指南
type: guide
status: active
implements:
  - src/mcp/server.ts
  - src/mcp/tools.ts
source_refs:
  - src/query/context-builder.ts
---

# Agent 集成指南

MDGraph 通过统一的 stdio MCP 服务向各类编码代理暴露 5 个只读查询工具。所有宿主的接入方式一致：启动同一个 MCP 服务，在项目指令中引导代理“先查 MDGraph 文档图谱，必要时再直接读原文件”。

## 核心定位与使用原则

MDGraph 是项目的**显式文档上下文层**，不是隐式记忆库，也不是源码 AST 图谱。在给代理配置规则时，遵循以下分工：

1. **不确定工作区是否已建立索引时**：先调用 `mdgraph_status`。
2. **跨文档设计、决策或排障问题**：优先调用 `mdgraph_context`（如架构设计、ADR、运维手册、接口文档、事故复盘或源码影响链）。若任务中已提及相关文件路径，通过 `knownFiles` 传入；若宿主上下文窗口较紧，通过 `maxChars` 限制总字符数。
3. **快速查找具体名词、路径或错误码**：调用 `mdgraph_search`。
4. **已锁定具体文档、章节锚点、实体或源码文件时**：调用 `mdgraph_node`（可附带 `direction`、`depth`、`limit` 查看上下游关联）。
5. **需要确认两个文档、实体或源码文件之间如何关联时**：调用 `mdgraph_trace`。
6. **何时直接读取原始文件**：仅当索引不可用、返回片段不足以支撑结论、需要查看完整上下文邻接行，或用户明确要求检查原文时，再回退到文件读取工具。

> 如果索引已过时（`stale`）或无法确认新鲜度，MCP 查询工具会在文本开头附加 `⚠️ MDGraph freshness warning` 横幅，并在 `structuredContent` 中附带 `freshness` 字段。这表示部分文档自上次建库后被修改过，并非 MCP 服务故障——按提示刷新索引或直接核对对应文件即可。

---

## MCP 服务配置

### 1. 安装与初始化

先全局安装公开包（或使用源码构建产物 `dist/bin/mdgraph.js`）：

```bash
npm install -g @daogee/mdgraph
```

在接入 MCP 前，为目标项目完成一次初始化建库：

```bash
mdgraph init --path "/absolute/path/to/project" --docs "docs/**/*.md" "README.md"
```

### 2. 注册 stdio MCP 服务

在支持 MCP 的客户端中配置如下服务条目（将 `/absolute/path/to/project` 替换为你的项目绝对路径）：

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

- 如果客户端未继承终端 `PATH` 导致找不到 `mdgraph`，用 `which mdgraph`（macOS / Linux）或 `where mdgraph`（Windows）返回的绝对路径替换 `"command"`。
- `serve --mcp` 在启动时会索引一次，并默认在后台持续监听 Markdown 变更以保持图谱新鲜。

#### 可选：双进程或只读模式

如果希望把监听进程与 MCP 服务分开管理，或者需要挂载只读项目目录，可以拆分为：

```bash
# 进程 1：独立监听并写入索引
mdgraph watch --path "/absolute/path/to/project"

# 进程 2：只读提供 MCP 查询（每次查询读取已提交的私有数据库快照）
mdgraph serve --mcp --no-watch --path "/absolute/path/to/project"
```

在容器或受限环境中，只读归档也可以单独启动 `serve --mcp --no-watch`。

### 3. 确认 5 个工具就绪

重载 MCP 服务后，宿主应能看到以下 5 个工具（完整参数见 [CLI 与配置参考](CLI_and_Config_Reference.md#mcp-工具与参数)）：

| MCP 工具 | 对应 CLI | 核心用途 |
|---|---|---|
| `mdgraph_status` | `status` | 检查索引是否存在、是否过期以及内置监听器健康状态 |
| `mdgraph_context` | `context` | 任务启动首选：在字符预算内打包相关章节、关系路径、源码引用与风险提醒 |
| `mdgraph_search` | `search` | 关键词、实体、路径、命令或错误码快速定位 |
| `mdgraph_node` | `node` | 查看指定节点详情、知识卡片，或沿图边做多跳展开 |
| `mdgraph_trace` | `trace` | 追踪两个已知节点之间的关联路径与出处依据 |

---

## 写入项目代理指令

将以下共享指令放进宿主的规则文件（仓库内的 [agent-pack/mdgraph-agent-instructions.md](../../agent-pack/mdgraph-agent-instructions.md) 也提供了可直接复用的版本）：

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

## 常见宿主配置位置

各个宿主启动的是同一个 stdio 服务，差异仅在于配置文件和指令存放位置（更多示例见 [agent-pack/host-examples.md](../../agent-pack/host-examples.md)）：

| 宿主 | 配置与指令存放方式 | 不可用时的回退约定 |
|---|---|---|
| **Claude Code** | 在项目或用户 MCP 配置中添加 stdio 服务；将共享指令写入 `CLAUDE.md` | 若 `mdgraph_status` 显示未建库，直接用常规文件工具，除非用户要求建库 |
| **Cursor** | 在 Cursor MCP 设置中添加 stdio 服务；将指令写入项目 Rules | 用 MDGraph 获取文档上下文；代码实现细节仍通过编辑器搜索和源码阅读确认 |
| **Copilot Chat** | 在支持的 MCP 配置中添加服务；将指令写入 `.github/copilot-instructions.md` | 若 MCP 不可用，仅在用户要求时手动执行 `mdgraph` CLI |
| **Codex CLI** | 在 Codex MCP 配置中添加 stdio 服务；在仓库 `AGENTS.md` 中保留指令 | 批量读文档前先查询；未建库时回退到 shell/文件读取 |
| **通用 MCP 客户端** | 直接导入上文 JSON 模板与指令文本 | 将返回内容视为带出处证据的文档上下文，而非代码运行结论 |

---

## 典型工作流

### 1. 编码任务启动简报（Task-start brief）

1. 默认用 `serve --mcp` 保持文档图谱实时更新。
2. 调用 `mdgraph_status` 确认索引可用。
3. 将任务描述传入 `mdgraph_context`，把已知涉及的文档路径、具体章节（`path#anchor`）或代码路径传入 `knownFiles`，按需要指定 `preferType`（如排查线上问题传 `"runbook"`）或 `maxChars`。
4. 对于截断章节（`truncated: true`），利用返回的 `lines` 行号范围或 `anchor` 精确读取原文。

### 2. 从源码文件反查受影响的文档

修改某个源文件前，想知道哪些说明手册或设计文档依赖于它：

- MCP 调用：`mdgraph_node`，参数 `{"query": "src/example.ts", "direction": "in", "depth": 2}`
- CLI 调用：`mdgraph node "src/example.ts" --direction in --depth 2`

第一跳会列出直接引用该源码的文档，第二跳会进一步找出链接到这些文档的上级指南，每一步都会标出关系类型与来源依据。

### 3. 排查关系链与影响路径

1. 若节点全名不明确，先分别用 `mdgraph_search` 查出两端节点。
2. 对两端节点调用 `mdgraph_trace`。
3. 如需理解路径中某份文档的上下文正文，再调用 `mdgraph_context`。

### 4. 文档体检与项目 Wiki 维护

文档体检（`doctor`）与项目 Wiki 维护（`wiki`）属于 CLI 工作流，MCP 刻意保持 5 个检索工具不予扩展。具体命令见 [文档治理与 Wiki 工作流](Governance_and_Wiki.md)。

---

## 故障排查与已知边界

- **MCP 启动报错或工具未响应**：先重试一次 `mdgraph_status`，区分是宿主桥接问题还是索引问题；需要查看服务端日志时，以环境变量 `MDGRAPH_MCP_DEBUG=1` 启动服务，检查标准错误输出（`stderr`）中的 `initialize`、传输层与 `tools/call` 阶段日志。
- **索引路径受限**：MCP 服务绑定在启动时的 `--path` 项目根目录内，`initialize` 根目录和工具参数 `projectPath` 都不能越出该服务根目录。指向服务目录外部的符号链接不会自动获得访问授权，跨项目需单独起一个 MCP 实例。
- **轻量状态 vs 完整体检**：`mdgraph_status` 做的是基于文件列表和修改时间/哈希的轻量新鲜度检查；如果需要检测死链、失效源码引用或生命周期冲突，应运行 `mdgraph doctor --json`。
- **关于自动参数调节**：当调用 `mdgraph_search` / `mdgraph_context` 未显式传入 `limit` 或 `maxChars` 时，MCP 会根据查询词长度、索引文档规模及 `knownFiles` 自动计算合理的返回条数与字符预算，但最终宿主侧的 Token 配额仍由客户端和代理控制。
