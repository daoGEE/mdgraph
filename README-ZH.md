<div align="center">

# MDGraph

### 让编码代理找到任务需要的项目文档。

**MDGraph 为项目 Markdown 建立本地图谱，向编码代理提供相关原文章节、文档之间的关系，以及每条结果的选取原因。**

[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](https://opensource.org/licenses/MIT)
[![CI](https://github.com/daoGEE/mdgraph/actions/workflows/ci.yml/badge.svg)](https://github.com/daoGEE/mdgraph/actions/workflows/ci.yml)
[![Node](https://img.shields.io/badge/Node-22%2B%20with%20FTS5-brightgreen.svg)](https://nodejs.org/)
[![Release](https://img.shields.io/github/v/release/daoGEE/mdgraph?include_prereleases&label=release)](https://github.com/daoGEE/mdgraph/releases)

<a href="./README.md">English</a> · <a href="./docs/ZH/README.md">文档</a> · <a href="./docs/ZH/Agent_Integration.md">代理集成</a>

</div>

一次编码任务可能同时受架构决策、API 规格和运维说明约束，而这些内容分散在不同文件里。MDGraph 将关键词和实体匹配与图谱关系扩展结合，在字符数限制内整理相关原文章节。每项结果都保留文档位置和选取原因，方便代理引用或继续阅读。

你可以用它在任务开始前收集文档、查找引用某个源码路径的说明，或追溯决策与设计之间的关系。核心流程在本地运行，无需 LLM 或 embedding 服务。MDGraph 返回文档证据，编码代理据此分析任务并回答问题。

## 一次真实的跨文档查询

假设 MCP 文档监听报告 `ENOSPC`，代理需要同时找到错误恢复规则和使用该监听器的服务启动方式。

```mermaid
flowchart LR
    query["查询<br/>ENOSPC"]
    operations["Operations<br/>直接命中<br/>监听故障恢复规则"]
    directory["文档目录<br/>Use MDGraph"]
    integration["Agent Integration<br/>关联结果<br/>MCP 服务启动方式"]

    query ==>|关键词匹配| operations
    directory -->|Markdown 链接| operations
    directory -.->|Markdown 链接 / 图谱扩展| integration

    classDef neutral fill:#f8fafc,stroke:#64748b,color:#334155;
    classDef direct fill:#eff6ff,stroke:#2563eb,color:#1e3a8a,stroke-width:2px;
    classDef related fill:#fffbeb,stroke:#b45309,color:#78350f,stroke-width:2px;
    class query,directory neutral;
    class operations direct;
    class integration related;
    linkStyle 0 stroke:#2563eb,stroke-width:3px;
    linkStyle 1 stroke:#64748b,stroke-width:1.5px;
    linkStyle 2 stroke:#b45309,stroke-width:2px;
```

蓝色表示直接文本命中，橙色与虚线表示沿文档关系找到的结果。文档箭头保留[文档目录](./docs/EN/README.md#use-mdgraph)中的实际链接方向；检索先从 Operations 沿链接反向找到目录，再从目录正向找到 Agent Integration。

以下摘录来自对本仓库 `docs/EN` 文档实际运行的 CLI 查询，未启用 embedding。其他结果和中间内容用 `[...]` 标记省略；文件位置、选取原因和英文原文均保留。

```text
$ mdgraph context "ENOSPC"

## 1. docs/EN/Operations.md:32
Reason: FTS5 content match; RRF fusion (fts#1)
[...]
Startup registration errors are fatal. A later successful index can recover an indexing failure. Runtime watch errors such as `ENOSPC` or `EMFILE` set `coverageReliable: false`; a successful manual or triggered index does not prove missed native events are recovered, so health remains degraded until restart.
[...]
## 4. docs/EN/Agent_Integration.md:9
Reason: graph expansion via Operations <--LINKS_TO/markdown_link/0.9-- Use MDGraph | Use MDGraph --LINKS_TO/markdown_link/0.9--> MDGraph Agent Integration
[...]
For active documentation editing sessions, use `serve --mcp`; the same MCP process keeps the local graph fresh by default.
```

[Operations](./docs/EN/Operations.md#watch-modes) 提供错误处理规则：运行期间发生资源错误后，手动索引成功也不能证明监听已恢复，需要重启监听进程。[Agent Integration](./docs/EN/Agent_Integration.md) 中的章节没有提到 `ENOSPC`，但通过文档目录中维护的 Markdown 链接被一起检索出来，说明默认由 `serve --mcp` 保持图谱更新。结果保留了这条关联路径，代理可以区分直接文本匹配和相关背景。你的项目会根据自身已索引的文档和关系返回结果。

## 快速开始

需要一个包含 Markdown 文件的本地项目，以及 Node.js `>=22.5.0`，其内置 `node:sqlite` 必须支持 FTS5。如果 MDGraph 提示 FTS5 不可用，请换用较新的 Node 22 或更新版本的发行包后重试。运行环境排查见[运行与故障处理](./docs/ZH/Operations.md)。命令成功退出时，`node:sqlite` 的实验性警告可视为信息提示。

### 1. 安装 CLI

```bash
npm install -g @daogee/mdgraph
mdgraph --version
```

### 2. 为项目建立索引

将 `/absolute/path/to/project` 换成项目目录。路径含空格时保留引号。

```bash
mdgraph init --path "/absolute/path/to/project"
```

`init` 创建 `.mdgraph/config.json`，在 `.gitignore` 中加入生成图谱产物的忽略规则，并完成第一次 SQLite 索引。配置可以随项目提交，图谱保存在本地的 `.mdgraph/graph.db`。

默认扫描项目中的 `.md` 文件，包括根目录 README，并遵循 `.gitignore` 和内置排除规则。已有配置会保留。如需调整扫描范围，修改 `.mdgraph/config.json` 的 `docs.include` / `docs.exclude`，然后运行 `mdgraph index --path "/absolute/path/to/project"`。配置与索引细节见[运行与故障处理](./docs/ZH/Operations.md)。

### 3. 确认索引可用

```bash
mdgraph status --freshness --path "/absolute/path/to/project"
```

确认文档计数大于零，且索引状态为 `fresh`。如果文档数为零，检查 `docs.include`、`docs.exclude` 和 `.gitignore` 是否包含或排除了目标 Markdown 路径，调整后使用相同的 `--path` 再运行 `mdgraph index`。如果索引已过期，也先用这条索引命令刷新，再查询。

### 4. 取回第一份上下文

从一篇已有 Markdown 文档中选一个标题或实体，替换下面的搜索文本；再将上下文查询换成项目中的实际任务。

```bash
mdgraph search --path "/absolute/path/to/project" "文档中的标题或实体"
mdgraph context --path "/absolute/path/to/project" "项目中的实际任务或文档问题"
```

`search` 返回排序后的文档位置和匹配原因。`context` 返回原文章节、路径、行号和选取原因；通过图谱扩展选中的内容还会保留关联路径。如果搜索没有结果，尝试从已索引文档中复制一个有辨识度的词语，并按第 3 步检查扫描范围。

后续修改 Markdown 后，使用相同的 `--path` 运行 `mdgraph index` 刷新图谱。下面的 MCP 接入方式会自动监听变化。

## 连接编码代理

### 1. 注册 MCP 服务

在宿主的 MCP 设置中添加 stdio 服务：命令为 `mdgraph`，参数为 `serve --mcp --path /absolute/path/to/project`。使用 JSON `mcpServers` 配置的客户端可采用以下模板：

```json
{
  "mcpServers": {
    "mdgraph": {
      "type": "stdio",
      "command": "mdgraph",
      "args": ["serve", "--mcp", "--path", "/absolute/path/to/project"]
    }
  }
}
```

宿主格式不同时，使用其原生配置方式填写相同命令和参数。[宿主接入说明](./docs/ZH/Agent_Integration.md#宿主说明)覆盖 Claude Code、Cursor、Copilot Chat、Codex CLI 和通用 MCP 客户端。如果宿主找不到 `mdgraph`，请将命令换成 `which mdgraph`（macOS/Linux）或 `where mdgraph`（Windows）返回的可执行文件绝对路径。

### 2. 启用服务并检查工具

在宿主中启用或重新加载服务。`serve --mcp` 在启动时索引一次，默认监听后续 Markdown 变化。确认宿主列出了以下五个工具：

| MCP 工具 | 对应 CLI 命令 | 用途 |
|---|---|---|
| `mdgraph_status` | `status` | 检查索引可用性、是否需要更新，以及集成监听器的状态 |
| `mdgraph_context` | `context` | 在字符数限制内收集相关原文章节 |
| `mdgraph_search` | `search` | 查找文档、标题、实体、命令或错误 |
| `mdgraph_node` | `node` | 查看已知文档、章节、实体或源码引用 |
| `mdgraph_trace` | `trace` | 追溯图谱路径，查看关系类型、来源和置信度 |

### 3. 验证代理查询

向代理发出指令：

```text
请先调用 mdgraph_status 检查这个项目的索引，再调用 mdgraph_context
收集“这里替换为项目中的实际任务”所需的文档。
回答时引用支持结论的文档路径和章节。
```

替换其中的任务描述，确认代理实际调用了这两个工具，并收到当前项目的结果。如需将这个流程写入项目指令或规则，可以使用[共享指令模板](./agent-pack/mdgraph-agent-instructions.md)。工具没有出现或调用失败时，按[代理集成文档](./docs/ZH/Agent_Integration.md#当前限制)排查。

## 高级功能与文档入口

以上流程使用默认本地索引。其他能力按需查看对应指南：

| 你需要做什么 | 对应指南 |
|---|---|
| 了解检索方式、中日韩文本匹配、可选 Ollama embedding 或 MMR 上下文选择 | [检索与上下文](./docs/ZH/Retrieval_and_Context.md) |
| 配置索引、查看监听状态、启用轮询或处理运行故障 | [运行与故障处理](./docs/ZH/Operations.md) |
| 用 `doctor` 查看失效链接、源码引用和文档健康状况 | [Doctor 输出说明](./docs/ZH/Output_Contracts.md#doctor---json) |
| 运行结构化治理查询，或根据语义向量派生文档关系（实验性） | [结构化查询与派生关系](./docs/ZH/Structured_Query_and_Relationships.md) |
| 查看知识卡片，或规划与维护 Wiki（实验性） | [Knowledge Card 与 Wiki 工作流](./docs/ZH/Knowledge_Cards_and_Wiki_Workflow.md) |
| 对接 CLI/MCP 的 JSON 输出 | [输出契约](./docs/ZH/Output_Contracts.md) |
| 了解处理流程、模块职责和图谱记录 | [架构说明](./docs/ZH/Architecture.md) |

完整指南见[文档目录](./docs/ZH/README.md)。命令和工作流指引可使用 `mdgraph help`、`mdgraph help <command>` 或 `mdgraph usage` 查看。可复用的 MCP 配置和提示词位于 [agent-pack](./agent-pack/README.md)。

## 验证与兼容性

仓库评估样例覆盖决策、设计、API、运维手册、事故记录、源码引用、被取代文档和中日韩文本检索。这些检查验证已记录的检索与接口行为；实际编码代理的效率收益需要另外测量。方法与证据限制见[评估问题](./docs/ZH/Evaluation_Questions.md)。

[公开契约](./docs/ZH/Public_Contracts.md)说明稳定接口和实验性接口，包含 [1.0 兼容性基线](./docs/ZH/Public_Contracts_1.0.md)。维护者按[发布检查清单](./docs/ZH/Release_Checklist.md)验证版本。

## 开发与社区

在源码目录中运行：

```bash
npm install
npm run docs:check
npm run typecheck
npm test
npm run build
```

开发与冒烟检查说明见 [CONTRIBUTING.md](./CONTRIBUTING.md)。Bug 和具体功能建议可以提交到 [GitHub Issues](https://github.com/daoGEE/mdgraph/issues/new/choose)，安全问题按 [SECURITY.md](./SECURITY.md) 报告。欢迎分享在自己项目中有效的使用流程。

## 许可证

[MIT](./LICENSE)
