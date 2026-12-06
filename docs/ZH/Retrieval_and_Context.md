---
title: 检索与上下文指南
type: guide
status: active
source_refs:
  - src/query/search.ts
  - src/query/context-builder.ts
  - src/query/knowledge-card.ts
  - src/query/node-traversal.ts
  - src/extraction/entity-extractor.ts
  - src/semantic/provider.ts
  - src/semantic/ollama-provider.ts
---

# 检索与上下文指南

MDGraph 默认组合**全文索引、精确实体和图谱关系**三套确定性机制完成检索，不强制要求部署语言模型或向量服务；如有需要，也可以按需开启本地 Ollama 语义向量和真 MMR 多样性打包。

## 三路搜索与融合排序

执行 `mdgraph search` 时，检索器并行运行以下通道，再通过**倒数排名融合（RRF）**合并结果：

1. **FTS5 全文通道（含中日韩 n-gram）**
   对章节文本块建有外部内容 FTS5 索引。查询时会先对词元去重，在各查询组的首尾分配最多 48 个词元——英文标识符、完整数字版本号和日期各自独立成组，连续中日韩（CJK）文本则自动补充二元/三元字符切片（n-gram）。
   - 对于词元片段超过 12 个的长查询，候选池会随文档总数动态放大（最多 128 条），优先按查询组覆盖率排序并按章节字符长度做平方根归一化（`sqrt(max(300, 章节字符数) / 300)`），再参考 BM25 决出平局。
   - 对于短关键词查询，保留 BM25 基础分贡献。
2. **精确实体通道**
   将规范化后的完整查询文本直接比对已索引实体（包括中文概念名与小写配置键）。即使某个实体只声明在文档前置元数据的 `defines` 中、正文没有重复该词，也能被准确命中。
3. **可选语义向量通道（Ollama）**
   仅当配置启用并建好对应向量索引后生效，作为 RRF 的额外补充信号，不替代前两路确定性通道。

同一篇文档或章节如果通过多条路径同时命中，融合后会保留最高基础分，并将各通道的匹配原因与命中实体合并，最终 order 还会结合文档的生命周期状态与可信等级调整。每条结果都会保留清晰的 `reason` 说明（例如 `RRF fusion (fts#1, entity#1)`）。

> **说明**：CJK n-gram 能显著改善未分词连续中文/日文句子的字面召回，但它仍是词法匹配，不提供同义改写或跨语言翻译。需要语义近义检索时，请启用 Ollama 向量检索。

---

## 开启可选本地语义向量（Ollama）

默认配置关闭了向量索引（`embedding.enabled: false`）。内置的 `local-hash` 仅为历史兼容保留的确定性词法特征哈希，不是神经网络语义向量。若需语义匹配，请配置本地运行中的 Ollama 服务：

```json
{
  "embedding": {
    "enabled": true,
    "provider": "ollama",
    "model": "nomic-embed-text",
    "dimensions": 768,
    "endpoint": "http://127.0.0.1:11434",
    "timeoutMs": 30000,
    "batchSize": 16
  }
}
```

配置完成后，执行全量语义索引并检查状态：

```bash
mdgraph index --full --semantic --path "/path/to/project"
mdgraph semantic status --path "/path/to/project"
mdgraph search --semantic --path "/path/to/project" "会话超时后如何重试"
```

- **原子写入**：所有文本块的向量都在写库前生成完毕；一旦 Ollama 报错或超时，旧图谱保持原样，不会提交半残的向量索引。
- **查询自动降级**：查询时如果遇到服务不可达、超时、模型缺失或向量未覆盖全部文本块，MDGraph 会自动退回全文 + 实体 + 图谱检索，并在结果中附带 `semanticDiagnostic` 诊断，不会让可用结果变成报错。

---

## 上下文打包与图扩展

`mdgraph context`（以及 MCP `mdgraph_context`）专为编码代理设计：它从 `search` 的高分章节出发，沿非包含关系边做有界图谱扩展，最终在字符预算（`maxChars`）内组装出可直接阅读的上下文包。

### 候选优先级与已知文件提示

打包时按以下顺序引入材料，共享同一个 `maxChars` 预算：

1. **已知文件（`knownFiles`）**：MCP 与库调用传入文档路径、`path#anchor` 章节或源码路径时优先处理。短文档在配额允许时尽量带出完整章节，长文档先按文件内 FTS（BM25 排序）取前 4 个相关章节及概览；短文档未用完的配额会流转给长文档。
2. **直接命中章节**：按检索相关度排序引入。长查询按实际文本长度分配剩余预算；短关键词查询按最多 6 个直接命中切分初始单项份额。
3. **图扩展关联章节**：通过 `LINKS_TO`、`DEPENDS_ON`、`IMPLEMENTS`、`REFERENCES_SOURCE` 等非包含边向外扩展，按文档轮询引入邻居章节，并在 `edgePath` 中完整记录每一步跳转路径。

### 两种打包策略与文档类型偏好

- **默认策略（`mmr-style-document-round-robin`）**：已知文件与图扩展按文档轮流引入，直接命中保持相关度顺序，防止高分文档的多个关键章节被大量低分文档挤到后面；计算开销极低、行为完全确定。
- **真 MMR 策略（`--packing mmr` / `packingStrategy: "mmr"`）**：在各个优先级内部，按公式最大化综合得分，同时剪除同文档内相似度 `>= 0.8` 的近重复章节（但不同文档的首个候选总是保留）：
  ```text
  lambda * 查询相关度 - (1 - lambda) * 与已选内容的最大相似度
  ```
  当两个候选都具备当前配置的存储向量时使用余弦相似度；否则回退到基于 Unicode 词元的 Jaccard 相似度。可通过 `--mmr-lambda <0..1>` 调节相关度与多样性权重。

- **文档类型偏好（`--prefer-type` / `preferType`）**：排查故障时（如 `--prefer-type runbook`），两种策略都会将直接命中里排名最高的对应类型章节提前到首个直接命中位置，同时不影响其他类型和图扩展结果继续入选。

### 片段定位与恢复字段

为了不超出预算，过长的单节正文会从最相关的段落开始截取，标记 `truncated: true`，并通过 `lines` 返回实际起止行号。结果中还保留 `nodeId`、`documentId`、`sectionId`、`anchor`、`sourceRefs` 与 `riskNotes`（如已废弃提示或潜在风险字符提示），方便代理后续精确读全文或调用 `node` / `trace`。

需要分析打分与淘汰明细时，运行：

```bash
mdgraph context --packing mmr --mmr-lambda 0.65 --debug --json \
  --path "/path/to/project" "session recovery"
```

---

## 节点遍历与知识卡片

### 多跳图遍历

使用 `mdgraph node` 或 MCP `mdgraph_node` 时，传入 `--direction`（`in` 或 `out`）、`--depth` 或 `--limit` 即可查看节点在图中的上下游影响链：

```bash
mdgraph node "src/auth/AuthService.ts" --direction in --depth 2 --path "/path/to/project"
```

- **逐跳可追溯**：结果按跳数从少到多排序，保留每一步真实的边方向（`edgeFromId` / `edgeToId`）、关系类型、来源依据（`provenance`）与置信度。
- **文档与章节衔接**：查询整篇文档时会自动收集其下所有章节携带的边；若某条路径通过同一文档的不同章节跳转继续，会在 `viaDocument` 中明确标注衔接文档。

### 动态知识卡片（Knowledge Card，实验性）

`node` 命令会即时组装一张非持久化的知识卡片（`card`），汇总节点身份、定义实体、关联源码、相关文档以及有数量上限的推荐阅读路径（`nextReads`）。卡片通过 `association` 区分三种证据归属：
- `direct`：节点自身直接拥有的事实。
- `inherited`：章节从所属文档继承来的背景（如文档级声明的 `source_refs`）。
- `related`：经关联文档或实体间接找到的背景参考（不代表该实体直接实现了这些源码）。

整张卡片的序列化 JSON 严格控制在默认 `4,000` 字符预算内，裁剪时优先保留 `direct` 证据。`context` 结果仅在原始正文装入后仍有富余预算时，才为排在前面的条目补充 `cardSummary`，绝不会为了塞摘要而删减原文章节。
