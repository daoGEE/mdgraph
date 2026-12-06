<div align="center">

# MDGraph

### 让编码代理精准获取项目所需的文档上下文

**MDGraph 将项目 Markdown 构建为本地文档图谱，向编码代理提供原文章节、文档间关联路径与每条结果的选取依据。**

[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](https://opensource.org/licenses/MIT)
[![CI](https://github.com/daoGEE/mdgraph/actions/workflows/ci.yml/badge.svg)](https://github.com/daoGEE/mdgraph/actions/workflows/ci.yml)
[![Node](https://img.shields.io/badge/Node-22%2B%20with%20FTS5-brightgreen.svg)](https://nodejs.org/)
[![Release](https://img.shields.io/github/v/release/daoGEE/mdgraph?include_prereleases&label=release)](https://github.com/daoGEE/mdgraph/releases)

<a href="./README.md">English</a> · <a href="./docs/ZH/README.md">中文文档</a> · <a href="./docs/ZH/Quick_Start_and_Markdown_Guide.md">快速上手</a> · <a href="./docs/ZH/Agent_Integration.md">Agent 集成</a>

</div>

一项开发任务往往同时受架构决策、接口规格与运维手册制约，而这些内容分散在不同 Markdown 文件中。MDGraph 结合全文关键词、技术实体和显式图谱关系，在可控字符预算内提取最相关的原文章节，并保留精确行号与选取原因，方便编码代理直接引用或继续定位原文。

核心索引与检索全部在本地 SQLite 运行，**无需云服务、大语言模型或外部向量库**。MDGraph 负责提供可追溯的文档证据，把推理与改代码留给编码代理。

---

## 一次真实的跨文档检索

假设在排查 MCP 监听异常时遇到状态字段 `coverageReliable`，代理需要同时定位错误处理规则和相关联的引导文档。

```mermaid
flowchart LR
    query["查询<br/>coverageReliable"]
    operations["运行与故障处理<br/>直接命中<br/>Watch 健康状态与 ENOSPC 恢复"]
    quickstart["快速上手与规范<br/>下一步引导"]
    integration["Agent 集成指南<br/>图谱扩展结果<br/>MCP 服务启动方式"]

    query ==>|全文匹配| operations
    quickstart -->|Markdown 链接| operations
    quickstart -.->|Markdown 链接 / 图谱扩展| integration

    classDef neutral fill:#f8fafc,stroke:#64748b,color:#334155;
    classDef direct fill:#eff6ff,stroke:#2563eb,color:#1e3a8a,stroke-width:2px;
    classDef related fill:#fffbeb,stroke:#b45309,color:#78350f,stroke-width:2px;
    class query,quickstart neutral;
    class operations direct;
    class integration related;
    linkStyle 0 stroke:#2563eb,stroke-width:3px;
    linkStyle 1 stroke:#64748b,stroke-width:1.5px;
    linkStyle 2 stroke:#b45309,stroke-width:2px;
```

以下摘录来自针对本仓库 `docs/ZH/` 中文文档（未启用向量）的真实 CLI 查询，省略部分中间条目与段落标记为 `[...]`：

```text
$ mdgraph context "coverageReliable"

## 1. docs/ZH/Operations.md:60
Reason: FTS5 content match; RRF fusion (fts#1)
[...]
> **注意**：启动注册失败属于致命错误；但运行期间发生 `ENOSPC`（inotify watch 数耗尽）或 `EMFILE`（打开文件句柄超限）时，`coverageReliable` 会变为 `false`。此后即使手动或触发一次 `index` 成功，也无法证明期间遗漏的原生事件已补回，因此健康状态会保持 `degraded` 直到重启监听进程。

## 2. docs/ZH/Agent_Integration.md:12
Reason: graph expansion via 运行与故障处理 <--LINKS_TO/markdown_link/0.9-- 下一步 | 下一步 --LINKS_TO/markdown_link/0.9--> Agent 集成指南
[...]
MDGraph 通过统一的 stdio MCP 服务向各类编码代理暴露 5 个只读查询工具。所有宿主的接入方式一致：启动同一个 MCP 服务，在项目指令中引导代理“先查 MDGraph 文档图谱，必要时再直接读原文件”。
```

虽然 [Agent 集成指南](./docs/ZH/Agent_Integration.md) 中并未出现 `coverageReliable` 一词，检索器依然顺着文档间维护的链接，从 [运行与故障处理](./docs/ZH/Operations.md#watch-监听模式与健康状态) 反向回溯到 [快速上手](./docs/ZH/Quick_Start_and_Markdown_Guide.md#下一步)，再正向找回相关服务说明，并完整保留了关系路径。

---

## 快速上手

运行要求：Node.js `>= 22.5.0`（且内置 `node:sqlite` 支持 FTS5，推荐使用 `22.23.2+` 或 `26.5.0+`）。命令正常退出时，`node:sqlite` 实验性警告仅作信息提示。

### 1. 安装与初始化

```bash
npm install -g @daogee/mdgraph
mdgraph init --path "/absolute/path/to/project"
```

`init` 会创建可提交至 Git 的 `.mdgraph/config.json`、在根 `.gitignore` 中忽略本地数据库产物，并完成首次扫描建库。

### 2. 验证状态并执行首次查询

```bash
mdgraph status --freshness --path "/absolute/path/to/project"
mdgraph search --path "/absolute/path/to/project" "文档标题、实体或错误码"
mdgraph context --path "/absolute/path/to/project" "描述当前开发任务或问题"
```

后续更新 Markdown 后运行 `mdgraph index --path "/absolute/path/to/project"` 即可按哈希增量刷新。如何通过前置元数据、链接与行内代码写出图谱友好的文档，请阅读 [快速上手与 Markdown 文档规范](./docs/ZH/Quick_Start_and_Markdown_Guide.md)。

---

## 接入编码代理（MCP）

在 Claude Code、Cursor、Copilot Chat、Codex CLI 或其他 MCP 客户端中注册同一个 stdio 服务（完整配置说明见 [Agent 集成指南](./docs/ZH/Agent_Integration.md)）：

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

`serve --mcp` 在启动时索引并在后台自动监听文档变更。确认宿主已加载以下 5 个工具：

| MCP 工具 | 对应 CLI | 用途 |
|---|---|---|
| `mdgraph_status` | `status` | 检查索引可用性、新鲜度与内置监听状态 |
| `mdgraph_context` | `context` | 任务启动首选：在字符预算内收集相关章节与路径依据 |
| `mdgraph_search` | `search` | 按关键词、实体、配置项或错误码快速定位 |
| `mdgraph_node` | `node` | 查看节点详情、知识卡片与多跳上下游关系 |
| `mdgraph_trace` | `trace` | 追踪两个已知节点之间的关联路径 |

可复用的共享代理指令、宿主示例与技能文件位于 [agent-pack](./agent-pack/README.md)。

---

## 文档导航

完整指南入口见 [MDGraph 中文文档](./docs/ZH/README.md)：

| 主题 | 文档链接 |
|---|---|
| 安装、5 分钟上手与 Markdown 建模规范 | [快速上手与 Markdown 文档规范](./docs/ZH/Quick_Start_and_Markdown_Guide.md) |
| MCP 配置、宿主说明与排障 | [Agent 集成指南](./docs/ZH/Agent_Integration.md) |
| 全量 CLI 命令、MCP 参数与 `.mdgraph/config.json` | [CLI 与配置参考](./docs/ZH/CLI_and_Config_Reference.md) |
| 三路检索、CJK 匹配、可选 Ollama 向量、MMR 与知识卡片 | [检索与上下文指南](./docs/ZH/Retrieval_and_Context.md) |
| `doctor` 体检、结构化 `query`、派生关系与 Wiki 维护 | [文档治理与 Wiki 工作流](./docs/ZH/Governance_and_Wiki.md) |
| 增量一致性、解析缓存、Watch 故障恢复与安全边界 | [运行与故障处理](./docs/ZH/Operations.md) |
| 架构流水线、SQLite 数据模型、JSON 样例与兼容性契约 | [架构与公开契约](./docs/ZH/Architecture_and_Contracts.md) |
| 内置评估集、基线回归套件与版本发布清单 | [评估、基线与发布](./docs/ZH/Evaluation_and_Release.md) |

---

## 本地开发与许可

```bash
npm install
npm run docs:check
npm run typecheck
npm test
npm run build
```

参与贡献请参考 [CONTRIBUTING.md](./CONTRIBUTING.md)，安全漏洞报告请见 [SECURITY.md](./SECURITY.md)。本项目基于 [MIT](./LICENSE) 协议开源。
