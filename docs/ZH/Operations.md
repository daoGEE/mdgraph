---
title: 运行与故障处理
type: runbook
status: active
defines:
  - MDGraphOperationsZH
source_refs:
  - src/indexer.ts
  - src/parser/parse-cache.ts
  - src/parser/document-identities.ts
  - src/scanner/gitignore.ts
  - src/watcher/file-watcher.ts
  - src/watcher/watch-health.ts
  - src/semantic/status.ts
---

# 运行与故障处理

本手册说明 MDGraph 长期运行时的索引新鲜度校验、增量一致性机制、监听模式故障恢复、Ollama 异常处理及环境安全边界。

---

## 索引与新鲜度检查

在依赖陌生仓库或长时间运行的服务前，建议先确认索引状态：

```bash
mdgraph status --freshness --path "/path/to/project"
mdgraph status --storage --path "/path/to/project"
mdgraph doctor --path "/path/to/project"
```

- 若 `status --freshness` 返回 `stale`，表示磁盘上有新增、修改或删除的文档尚未同步，应先运行 `mdgraph index`。
- `doctor` 的图健康规则与 `relationships derive` 均要求索引处于 `fresh` 状态，避免拿当前文件与旧图状态混合判断。

---

## 增量一致性与解析缓存

### 1. 增量同步与自动重建边界

- **哈希增量**：`mdgraph index` 默认读取当前 Markdown 字节并计算内容哈希，只更新增删改的文档及其全文索引、向量和受影响边。
- **全局关系重协调**：每次增量更新都会基于全部已解析文档重新解析链接与别名歧义，因此新增或删除某篇文档后，未修改文档的指向关系与歧义状态也会同步修正。
- **配置变更触发范围**：SQLite 元数据会记录影响抽取规则的配置与提交代数（generation）。改动 `docs`、`index`、`entities` 等提取设置时会自动重建图谱，但**向量配置未变时保留未受影响的派生 `RELATED_TO` 边**；仅改动 `search` 等纯查询设置不触发重建。
- **显式全量重建**：变更 embedding 模型或维度、需要清除全部派生边，或希望通过 `VACUUM` 回收旧页空间时，运行 `mdgraph index --full`。

### 2. 解析缓存与并发保护

- **本地解析缓存**：增量索引会在 `.mdgraph/parse-cache` 中缓存解析结果（容量上限 `8 MiB`）。路径、内容哈希与解析器版本完全一致时直接复用 AST 与链接结果，再统一重算项目图关系。`index --full` 会跳过缓存强制重新解析。
- **并发提交冲突**：如果两个索引进程并发修改同一数据库并检测到代数变更，后提交方会自动重新扫描一次；若持续冲突会明确报错，稍后重试即可。
- **单文件解析失败容错**：某篇 Markdown 解析失败时，会跳过该文件并保留其上一次成功的图谱记录，避免直接破坏可用索引；修复该文件后，即使其内容回到上次成功时的样子，下一次扫描也会重新纳入并恢复关系。

### 3. 重名文档 `id` 与 `.gitignore` 规则

- **重复 `id` 处理**：多份文档声明了相同的 Front matter `id` 时，MDGraph 不会覆盖或丢弃文件，而是分别按精确相对路径生成独立节点 ID 入库，并在 `doctor` 中列出冲突文件及歧义引用。引用方写出带扩展名和准确大小写的相对路径即可消除歧义。
- **多级 `.gitignore` 规则**：启用 `index.followGitignore` 时，扫描与监听按从 Git 仓库根目录（非 Git 项目则为项目根目录）到文档所在目录的顺序逐级应用 `.gitignore`，同时覆盖已跟踪与未跟踪的 Markdown 文件。使用反向包含（如 `drafts/*` 后写 `!drafts/keep.md`）时注意：如果整级父目录 `drafts/` 被排除，需先重新放开父目录，子文件例外才能生效。

---

## Watch 监听模式与健康状态

独立监听器与内置监听的 MCP 服务均可自动维持索引最新：

```bash
mdgraph watch --path "/path/to/project"
mdgraph serve --mcp --path "/path/to/project"
```

- **去重与重载**：原生文件系统事件会先比对最近一次成功入库的文件哈希，内容未变不会重复建库。监听期间修改 `.mdgraph/config.json`（含 `parseMdx` 开关）或 `.gitignore` 时，会自动创建新监听器，就绪后再关闭旧监听器；若新配置语法有误，暂时沿用旧监听并标为 `degraded`，修好配置后自动恢复。
- **进程内健康快照**：MCP 模式会通过 `mdgraph_status` 的 `structuredContent.watchHealth` 暴露状态（仅在当前监听进程生命周期内持续，重启重新开始）：

| 状态 | 含义 | 运维处理 |
|---|---|---|
| `starting` | 正在注册监听目录或执行首次扫描 | 等待进入 `healthy` 或关注启动报错 |
| `healthy` | 监听注册正常，且最近一次索引成功 | 无需处理 |
| `degraded` | 索引曾失败，或原生文件监听覆盖已不可靠（`coverageReliable: false`） | 查看 `lastError`；索引失败在下次成功后恢复，但发生系统监听资源错误后须重启进程 |
| `failed` | 启动阶段即无法建立有效监听 | 修复报告的权限或路径错误后重启 |

> **注意**：启动注册失败属于致命错误；但运行期间发生 `ENOSPC`（inotify watch 数耗尽）或 `EMFILE`（打开文件句柄超限）时，`coverageReliable` 会变为 `false`。此后即使手动或触发一次 `index` 成功，也无法证明期间遗漏的原生事件已补回，因此健康状态会保持 `degraded` 直到重启监听进程。

### 轮询回退（Polling）

当操作系统 watch 上限无法调高、或网络挂载/虚拟文件系统导致原生事件不可靠时，可显式开启轮询（不会默认启用，因为会增加 CPU 与磁盘 I/O）：

```bash
mdgraph watch --poll --path "/path/to/project"
mdgraph serve --mcp --watch-poll --path "/path/to/project"
```

---

## 语义服务故障恢复（Ollama）

使用以下命令排查语义索引与向量状态：

```bash
mdgraph semantic status --path "/path/to/project"
```

| 故障现象 | 对查询的影响 | 恢复步骤 |
|---|---|---|
| 服务未启动、超时或返回非法 JSON | `search` / `context` 自动降级到全文与图谱检索，并输出 `semanticDiagnostic` | 启动 Ollama 或检查模型状态后重试查询；`embedding.timeoutMs` 覆盖响应头与完整正文读取 |
| 更改了 provider、model 或维度 | `semantic status` 提示 `needs_reindex` | 运行 `mdgraph index --full --semantic --path "/path/to/project"` 全量重建 |
| 语义索引中途失败 | 因向量在写库前生成，原有图谱保持完好无损 | 修复 Ollama 服务后重新运行索引 |
| 向量覆盖率不完整 | 语义查询降级；`relationships derive` 拒绝写库 | 重新执行完整语义索引以补齐所有文本块 |

---

## 只读 MCP 服务与目录安全边界

- **根目录锁定**：MCP 服务器启动时会对 `--path` 目录执行真实路径（realpath）解析并绑定根目录。`initialize` 根目录和每次工具传入的 `projectPath` 都必须位于该绑定目录内部。内部指向项目外的符号链接**不会**自动获得跨项目访问权限；如需查询外部项目，请针对该项目单独启动 MCP 实例。
- **只读模式与临时快照（`serve --mcp --no-watch`）**：开启 `--no-watch` 时以只读方式打开既有索引，可配合独立的 `mdgraph watch` 进程或用于只读挂载目录。每次工具调用会在系统临时目录读取一份包含已提交 WAL 的私有数据库快照（支持写时复制的文件系统几乎不占额外空间，否则需预留临时副本空间），查询结束自动清理。
- **旧版数据库兼容性**：兼容的旧索引可直接查询；若升级后某个查询提示缺少新表或新列，把 Markdown 与 `.mdgraph/config.json` 复制到没有旧 `graph.db` 的可写目录，重新运行 `mdgraph index`，再将 MCP 指向新目录即可。

---

## Node.js 构建要求与本地产物安全

- **Node.js FTS5 实测要求**：运行环境需要内置支持 FTS5 的 `node:sqlite`，不能只看版本号 `>= 22.5.0`。实测部分早期构建（如标准 `22.5.0` 和 `22.13.0`）未内置 FTS5；Node `22.23.2` 与 `26.5.0` 已通过完整测试。MDGraph 在初始化表结构前会主动探测，缺少时返回 `sqlite_fts5_unavailable` 升级提示。
- **仓库与发布安全**：
  - 不要把 `.mdgraph/graph.db`、`.mdgraph/parse-cache/`、私有 `bundle`（`.mdgraph/bundles/private/`）或含本地绝对路径的报告提交到版本库。
  - `.mdgraph/config.json` 不含凭据时推荐纳入 Git 管理（`embedding.endpoint` 禁止在 URL 中嵌入用户名和密码）。
  - 第三方工具或脚本请消费 `export graphjson` 输出，不要直接耦合 `.mdgraph/graph.db` 的内部表结构或 SQLite `rowid`。
