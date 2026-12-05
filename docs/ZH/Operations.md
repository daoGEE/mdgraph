---
title: 运行与故障处理
type: runbook
status: active
defines:
  - MDGraphOperationsZH
source_refs:
  - src/indexer.ts
  - src/watcher/file-watcher.ts
  - src/watcher/watch-health.ts
  - src/semantic/status.ts
---

# 运行与故障处理

本文说明长期运行 MDGraph 时的索引新鲜度、watch coverage、semantic provider 恢复和本地产物安全。

## 索引与新鲜度检查

在依赖陌生项目或长期运行的索引前，先显式检查状态：

```bash
mdgraph status --freshness --path /path/to/project
mdgraph status --storage --path /path/to/project
mdgraph doctor --path /path/to/project
```

`status --freshness` 会比较当前 Markdown 文件与已索引的 path/hash。`stale` 表示查询结果可能反映旧 graph state，应运行 `mdgraph index`。Doctor health predicate 和派生关系都要求 fresh index，并拒绝混合时间状态的结论。

增量索引会更新 changed/deleted document、对应 FTS record、vector 和相连的派生 edge。Embedding profile 改变、存储需要重建/压缩，或运维上希望做干净重建时，使用 `index --full`。

## Watch 模式

独立 watch mode 和集成 MCP serving 都可以保持索引最新：

```bash
mdgraph watch --path /path/to/project
mdgraph serve --mcp --path /path/to/project
```

原生 Markdown 变更事件会与最近一次成功索引保存的文件内容哈希比较。文件内容相同不会再次触发索引回调；真实修改、新增、删除和配置变更仍按原有流程更新。索引运行期间收到的事件会在本次索引结束后检查。

Watcher 通过 `WatchHandle.getHealth()` 暴露进程内 health snapshot。集成 MCP serving 会把它加入 `mdgraph_status.structuredContent.watchHealth`。

| 状态 | 含义 | 运维动作 |
|---|---|---|
| `starting` | 正在注册 watch 或执行初始 setup。 | 等待进入 healthy 或报告启动失败。 |
| `healthy` | 注册有效，最近一次索引成功。 | 无需动作。 |
| `degraded` | 索引失败，或原生 watch coverage 已不可靠。 | 检查最近错误；修复原因后重新索引或重启。 |
| `failed` | 启动阶段无法建立可靠 watch coverage。 | 修复报告的错误后再依赖 watch mode。 |

Snapshot 包含最近成功索引时间、最近错误、failure phase 与 normalized code、连续索引失败次数、coverage reliability、polling 和 closed 状态。它只在 watcher 进程内持续；重启会创建新的 health lifecycle。

启动注册错误是 fatal。索引失败可以在后续索引成功后恢复。`ENOSPC`、`EMFILE` 等运行期 watch error 会设置 `coverageReliable: false`；后续手动或触发索引成功并不能证明漏掉的原生事件已恢复，因此在重启前保持 degraded。

## Polling Fallback

默认使用原生文件系统事件。当操作系统 watch limit 无法提高或原生事件不可靠时，可以显式启用 polling：

```bash
mdgraph watch --poll --path /path/to/project
mdgraph serve --mcp --watch-poll --path /path/to/project
```

Polling 可能增加 I/O 与 CPU，因此不会自动开启。大型长期运行仓库应优先修复操作系统资源限制；无法控制环境时再使用 polling。

## Semantic Provider 恢复

使用以下命令检查 provider 和 vector 状态：

```bash
mdgraph semantic status --path /path/to/project
```

| 条件 | 查询行为 | 恢复方式 |
|---|---|---|
| Provider 不可用、超时或响应非法 | Search/context 降级到 FTS5/entity/graph 并报告 `semanticDiagnostic`。 | 恢复服务/模型后重试；词法结果仍可使用。 |
| Provider/model/dimensions 改变 | Status 报告需要重新索引。 | 运行 `mdgraph index --full --semantic`。 |
| 语义索引失败 | Embedding 在 mutation 前完成，因此既有 graph 保持不变。 | 修复 provider 后重新索引。 |
| Vector coverage 不完整 | 语义查询降级；派生关系拒绝修改。 | 重建完整语义索引。 |

`local-hash` 不需要外部服务，但它只是词法 feature hash，不能通过派生关系的 semantic-model 门禁。

## 派生关系刷新

派生 `RELATED_TO` edge 是可丢弃、非权威状态。文档变更会删除接触它的派生 edge，完整重建会删除全部派生关系。成功完成 full semantic index 后，如仍需要该层，应先执行 dry run，再显式刷新。详见[结构化查询与派生关系](Structured_Query_and_Relationships.md#派生相关文档关系)。

## 本地与发布产物

- 不要把 `.mdgraph/graph.db`、包含本地路径的 bundle/report 或私有评估语料加入 source control 或 release archive。
- `.mdgraph/config.json` 不含凭据时可以跟踪；MDGraph 会拒绝 endpoint URL 中嵌入的凭据。
- 结构化交换应使用已记录的 GraphJSON，不要依赖 SQLite 内部结构。
- 发布 MDGraph 本身前，运行[发布清单](Release_Checklist.md)，检查 `npm pack --dry-run --json`，并实际验证 packed package，不要假设仓库内容等同于 npm 内容。

## 服务目录与嵌入请求超时

MCP 按项目目录、配置和 SQLite 存储的实际文件目标检查访问范围。指向服务目录内部的链接仍可使用，也可以通过目录链接启动服务。访问外部项目时，请使用该项目的 `--path` 单独启动服务；服务目录内的链接不会自动授权访问外部目标。

`embedding.timeoutMs` 覆盖响应头与完整正文读取，包括错误响应。超时后 search/context 回退到全文与图谱检索；索引失败保留原有图谱。服务恢复后可以重试。

## 增量一致性与监听配置

索引在 SQLite 元数据中记录提取配置和提交版本。提取设置变化会重建相关图谱，纯查询设置不触发重建。增量更新根据全部已解析文档协调确定性关系，因此未修改文档的别名歧义也会更新。内容与 provider/model/dimensions 匹配的向量会复用。显式全量重建清除派生关系；提取配置引发的自动重建在向量配置不变时保留未受影响的派生关系。

并发提交发现索引版本变化时重新扫描一次，持续冲突会明确报错，可稍后重试。解析失败保留该文档原有图谱，报告跳过文件，并将未完成的配置重建留待重试。修复对应 Markdown 并重新索引后再依赖其内容。

增量索引会读取每份 Markdown 的当前字节并计算哈希值。精确路径、内容和解析版本匹配时，可从 `.mdgraph/parse-cache` 复用标题、链接等解析结果，随后重新解析全项目的图关系。缓存最多占用 8 MiB。全量索引会重新解析源文件。缓存缺失或无法使用时，索引照常解析源文件，并在可写时保存能够复用的条目。

多份文档使用同一个 front matter `id` 时，每份文件及其章节都会入库，并按精确路径获得独立的图节点 ID。冲突出现或解除时，图节点 ID 可能变化。引用时写出目标文件的相对路径、扩展名和实际大小写即可消除歧义。`doctor` 会列出冲突文件及有歧义的引用；引用能唯一定位后，索引会建立对应关系。

开启 `index.followGitignore` 时，扫描和监听按顺序应用从 Git 仓库根目录到文档所在目录的各级 `.gitignore`。项目位于 Git 仓库之外时，从项目根目录开始。例如，先写 `drafts/*`，再写 `!drafts/keep.md`，即可收录该文件。若排除了整个 `drafts/`，需先重新纳入父目录，子文件的反选才能生效。这些规则对已跟踪和未跟踪的 Markdown 都生效，同时遵守 MDGraph 的收录范围、内置排除项和显式排除配置。

Watch 会重载配置和 `.gitignore` 规则，包括 MDX 开关。新监听器就绪后再关闭旧监听器。配置暂时无效时保留原监听并报告 degraded；修复配置后自动重试恢复。

`serve --mcp --no-watch` 以只读方式查询已有索引。每次 MCP 工具调用都在系统临时目录读取一份新的私有快照，包含已提交到 WAL 的更改，查询结束后清理。项目目录可以只读，也可以由独立的 `mdgraph watch` 进程持续更新。文件系统支持时使用写时复制，其余情况下临时目录需要足够的空间存放数据库副本。兼容的旧索引可直接查询；如果某个查询缺表或缺列，把 Markdown 和项目配置复制到没有旧 `graph.db` 的可写目录，运行 `mdgraph index --path <副本目录>`，再将 MCP 指向副本。

升级后首次索引会重建旧版提取结果，为发生锚点冲突的小节分配独立 ID。增量索引提交时，已有读事务可以继续使用旧快照，新读事务可以看到本次变更。修复解析失败的文档后，即使内容与上次成功索引时相同，下一次成功扫描也会恢复相关链接。

## Node.js 构建要求

运行时需要具备启用 FTS5 的 `node:sqlite`，仅满足 22.5.0 版本号不够。Node 22.23.2 和 26.5.0 已通过本地完整测试。实测 22.5.0 和 22.13.0 标准构建缺少 FTS5，单独增加实验 SQLite 开关无法补足。MDGraph 在应用持久化 schema 之前检查实际能力，缺少时报告 `sqlite_fts5_unavailable` 并提示升级。通过扩展提供 FTS5 的构建仍可使用。

早期运行时 CI 只验证 SQLite 兼容行为与缺失能力的恢复提示，不代表标准 Node 22.5.0 可运行全部产品功能。Windows 由 CI 验证，跨平台发布前应检查对应提交的运行结果。
