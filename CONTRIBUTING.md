# Contributing to MDGraph / 参与贡献

Thanks for helping improve MDGraph. Please review the scope, development workflow, and verification checks below before opening a pull request.

## Before You Start

- Search [existing issues](https://github.com/daoGEE/mdgraph/issues) first.
- For bug reports, provide the smallest Markdown fixture and CLI/MCP command that reproduce the issue.
- For feature proposals, explain which coding-agent documentation workflow it improves. MDGraph intentionally stays a local-first Markdown document graph rather than a general RAG platform or source-code AST index.
- For contract-changing proposals, open an issue to align before writing code.

## Development Setup

Requires Node.js `>= 22.5.0` with FTS5 enabled in `node:sqlite` (`22.23.2+` or `26.5.0+` recommended).

```bash
git clone https://github.com/daoGEE/mdgraph.git
cd mdgraph
npm install
npm run typecheck
npm test
npm run build
```

When a command exits with code `0`, any experimental `node:sqlite` warning is informational.

## Pull Request Guidelines

- Keep changes focused and preserve the pipeline boundaries defined in [Architecture and Public Contracts](./docs/EN/Architecture_and_Contracts.md).
- Add focused Vitest tests for new behaviors or regressions.
- Update both English (`docs/EN/`) and Chinese (`docs/ZH/`) documentation together whenever user-facing behavior changes.
- Preserve deterministic parsing, stable ordering, explainable provenance, and local-first operation without mandatory cloud services.
- Run verification before pushing: `npm run docs:check`, `npm run typecheck`, `npm test`, `npm run build`, and `npm run task:public-check` (and smoke checks for broad/public changes).
- Never commit private documents, `.mdgraph/graph.db`, credentials, full agent transcripts, or local machine paths.

Complete repository engineering rules live in [AGENTS.md](./AGENTS.md).

---

## 中文贡献说明

感谢参与改进 MDGraph！提交 PR 或 Issue 前请了解以下约定：

- **提交前检索**：先查看已有 Issue；Bug 请附带最小可复现 Markdown 示例与命令行参数；涉及公开接口变更的大功能建议先开 Issue 对齐。
- **产品边界**：MDGraph 保持本地优先、确定性的 Markdown 文档图谱定位，不引入强制云服务或大语言模型。
- **双语同步与验证**：修改对外 CLI、MCP、配置或输出契约时，同步更新 `docs/EN/` 与 `docs/ZH/`；提交前跑通 `npm run docs:check`、`npm run typecheck`、`npm test`、`npm run build` 与 `npm run task:public-check`。
- **隐私安全**：切勿提交私有文档、`.mdgraph/graph.db`、密钥、完整代理对话记录或本机路径。
