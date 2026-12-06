# MDGraph 中文文档

[English](../EN/README.md)

MDGraph 是一个面向 AI 编码工作流的本地优先 Markdown 文档图谱工具。它把项目中的 Markdown 解析为文档、章节、实体、源码引用与可解释的关系边，保存在本地 SQLite 数据库中，让编码代理和开发者精准定位所需上下文，而不必把整个文档目录塞进提示词。

## 核心工作方式

```mermaid
flowchart LR
    md["项目 Markdown<br/>Front matter · 标题 · 链接 · 代码"] --> index["确定性索引<br/>解析 · 抽取 · 关系解析"]
    index --> db["本地 SQLite 图谱<br/>.mdgraph/graph.db + FTS5"]
    db --> cli["CLI 工作流<br/>查询 · 体检 · Diff · Wiki"]
    db --> mcp["MCP 服务（5 个工具）<br/>接入编码代理"]
```

- **默认纯本地、确定性运行**：不依赖云服务、大语言模型或外部向量服务即可完成建库与检索。
- **保留出处与原因**：每条结果都会给出文档路径、行号、匹配原因或图谱路径，方便继续阅读原文件或引用源码。

---

## 按需求选择文档

### 入门与日常使用

- [快速上手与 Markdown 文档规范](Quick_Start_and_Markdown_Guide.md) — 安装、5 分钟跑通建库与查询，以及如何通过前置元数据、标题和链接写出高质量图谱文档。
- [Agent 集成指南](Agent_Integration.md) — 通过 stdio MCP 服务接入 Claude Code、Cursor、Copilot Chat、Codex CLI 等宿主，包含工作流与排障方式。
- [CLI 与配置参考](CLI_and_Config_Reference.md) — 全部命令行子命令、参数选项，以及 `.mdgraph/config.json` 配置项的默认值与上限。

### 检索、治理与长期运维

- [检索与上下文指南](Retrieval_and_Context.md) — 全文（含中日韩 n-gram）、精确实体、可选 Ollama 向量与图谱扩展的组合原理，MMR 打包策略，以及节点图遍历和知识卡片。
- [文档治理与 Wiki 工作流](Governance_and_Wiki.md) — 使用 `doctor` 检查死链与源码失效、用结构化 `query` 审计文档、显式派生 `RELATED_TO` 关系，以及维护有证据支撑的项目 Wiki。
- [运行与故障处理](Operations.md) — 增量索引一致性、解析缓存、Watch 监听与轮询回退、Ollama 容错恢复、只读 MCP 服务及 Node.js FTS5 环境排查。

### 架构、契约与维护

- [架构与公开契约](Architecture_and_Contracts.md) — 模块流水线、SQLite 数据模型、CLI/MCP 输出 JSON 样例、兼容性边界与 1.0 基线。
- [评估、基线与发布](Evaluation_and_Release.md) — `eval` 评估集、仓库回归基线套件、性能采样方法与版本发布检查清单。

> 安装入口与中文快速演示见仓库根目录的 [中文 README](../../README-ZH.md)。
