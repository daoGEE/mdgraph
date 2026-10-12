import { describe, expect, it } from "vitest";
import { DEFAULT_CONFIG } from "../src/config/load-config.js";
import type { GraphRepository } from "../src/db/repositories.js";
import { searchGraph } from "../src/query/search.js";
import { ftsQueryFor, ftsQueryTokens, ftsQueryGroups } from "../src/utils/fts.js";

describe("FTS query allocation", () => {
  it("keeps compact long-query evidence ahead of a broad section with stronger BM25", () => {
    const query = "当前数据库版本是多少遇到未知更高版本应该怎样打开或恢复";
    const rows = [
      { document: { id: "broad", path: "broad.md", trustTier: "authored", status: "active" }, chunk: { content: query + "背景资料".repeat(2000) }, rank: -25 },
      { document: { id: "compact", path: "compact.md", trustTier: "authored", status: "active" }, chunk: { content: query }, rank: -1 }
    ] as ReturnType<GraphRepository["searchChunks"]>;
    const repository = {
      findEntitiesByNormalizedNames: () => [], entityDocumentFrequencies: () => new Map(),
      findEntityDefinitions: () => [], counts: () => ({ documents: 140 }), searchChunks: () => rows
    } as unknown as GraphRepository;
    expect(searchGraph(repository, DEFAULT_CONFIG, query, 1, { queryMode: "keyword" })[0].document.path).toBe("compact.md");
  });

  it("keeps relevant late candidates for long CJK queries within the bounded pool", () => {
    const query = "当前数据库版本是多少遇到未知更高版本应该怎样打开或恢复";
    const rows = Array.from({ length: 140 }, (_, index) => ({
      document: { id: String(index), path: `doc-${index}.md`, trustTier: "authored", status: "active" },
      chunk: { content: index === 110 ? query : "数据库" + "背景资料".repeat(500) },
      rank: -140 + index
    })) as ReturnType<GraphRepository["searchChunks"]>;
    let requestedLimit = 0;
    const repository = {
      findEntitiesByNormalizedNames: () => [], entityDocumentFrequencies: () => new Map(),
      findEntityDefinitions: () => [], counts: () => ({ documents: 140 }), searchChunks: (_query: string, limit: number) => {
        requestedLimit = limit;
        return rows.slice(0, limit);
      }
    } as unknown as GraphRepository;
    const results = searchGraph(repository, DEFAULT_CONFIG, query, 24, { queryMode: "keyword" });
    expect(requestedLimit).toBe(128);
    expect(results).toHaveLength(24);
    expect(results[0].document.path).toBe("doc-110.md");
  });

  it("deduplicates before the limit and preserves late CJK and ASCII terms", () => {
    const query = `${"预演正式导出编排清单作品修订冻结".repeat(5)} Windows`;
    const tokens = ftsQueryFor(query).split(" OR ");
    expect(tokens.length).toBeLessThanOrEqual(48);
    expect(new Set(tokens).size).toBe(tokens.length);
    expect(tokens).toContain("windows*");
    expect(tokens.some((token) => token.includes("冻结"))).toBe(true);
    expect(ftsQueryTokens("媒体导入")).toContain("媒体");
  });

  it("keeps release and deletion terms from the ends of mixed and long runs", () => {
    const release = ftsQueryFor("2026-10-12 图片提示 视频提示 安装包 Windows验收覆盖什么 0.6.2").split(" OR ");
    const deletion = ftsQueryFor("一个连续中文问句说明了许多前置背景和处理过程并继续讨论各种条件直到最后彻底清除后迟到任务能否复活原对象").split(" OR ");
    expect(release).toContain("windows*");
    expect(release).toContain("安装*");
    expect(deletion).toContain("迟到*");
    expect(deletion).toContain("复活*");
    for (const tokens of [release, deletion]) {
      expect(tokens.length).toBeLessThanOrEqual(48);
      expect(new Set(tokens).size).toBe(tokens.length);
    }
  });

  it("preserves the frequency stream used by existing local-hash vectors", () => {
    expect(ftsQueryTokens("alpha alpha")).toEqual(["alpha", "alpha", "alpha", "alpha"]);
    expect(ftsQueryTokens("恢复恢复")).toEqual(["恢复", "复恢", "恢复", "恢复恢", "复恢复"]);
    expect(ftsQueryFor("alpha alpha")).toBe("alpha*");
  });

  it("keeps numeric versions intact and gives a date one query group", () => {
    expect(ftsQueryFor("0.6.2 Windows")).toContain("(0 AND 6 AND 2)");
    expect(ftsQueryGroups("2026-10-12")).toEqual([["2026", "10", "12"]]);
  });

  it("ranks a candidate matching several query groups above single-group matches", () => {
    const query = "预演 正式导出 编排清单 作品修订 冻结";
    const rows = Array.from({ length: 40 }, (_, index) => ({
      document: {
        id: String(index),
        path: index === 39 ? "docs/implementation/pages-and-media.md" : `docs/other-${index}.md`,
        trustTier: "authored",
        status: "active"
      },
      section: undefined,
      chunk: { content: index === 39 ? query : "预演" },
      rank: 0
    })) as ReturnType<GraphRepository["searchChunks"]>;
    let requestedLimit = 0;
    const repository = {
      findEntitiesByNormalizedNames: () => [],
      entityDocumentFrequencies: () => new Map(),
      findEntityDefinitions: () => [],
      searchChunks: (_ftsQuery: string, limit: number) => {
        requestedLimit = limit;
        return rows.slice(0, limit);
      }
    } as unknown as GraphRepository;

    const results = searchGraph(repository, DEFAULT_CONFIG, query, 5, { queryMode: "keyword" });
    expect(requestedLimit).toBe(48);
    expect(results).toHaveLength(5);
    expect(results[0].document.path).toBe("docs/implementation/pages-and-media.md");
    expect(results[0].reason).toContain("matched 5 query groups");
    expect(results[0].reason).toContain("RRF fusion (fts#1)");
  });
});
