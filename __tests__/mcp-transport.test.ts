import { spawnSync } from "node:child_process";
import { once } from "node:events";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { PassThrough } from "node:stream";
import { describe, expect, it, onTestFinished } from "vitest";
import { databasePath } from "../src/config/load-config.js";
import { MCP_LIMITS } from "../src/config/limits.js";
import { openReadOnlyDatabase } from "../src/db/connection.js";
import { GraphRepository } from "../src/db/repositories.js";
import { createDatabase } from "../src/db/sqlite-adapter.js";
import { indexProject } from "../src/indexer.js";
import { MCPServer } from "../src/mcp/server.js";
import { StdioTransport } from "../src/mcp/transport.js";

describe("StdioTransport", () => {
  it("rejects invalid request IDs and tool arguments while accepting a following request", async () => {
    const input = new PassThrough();
    const output = new PassThrough();
    const server = new MCPServer(new StdioTransport(input, output), { watch: false });
    const receive = async (message: Record<string, unknown>) => {
      const response = once(output, "data");
      input.write(`${JSON.stringify({ jsonrpc: "2.0", ...message })}\n`);
      const [chunk] = await response as [Buffer];
      return JSON.parse(chunk.toString("utf8")) as unknown;
    };

    server.start();
    try {
      await expect(receive({ id: { bad: true }, method: "ping" }))
        .resolves.toMatchObject({ id: null, error: { code: -32600 } });
      await expect(receive({ id: 1, method: "tools/call", params: { name: "mdgraph_status", arguments: [] } }))
        .resolves.toMatchObject({ id: 1, error: { code: -32602, data: { layer: "tools.call.input" } } });
      await expect(receive({ id: "ping", method: "ping" }))
        .resolves.toEqual({ jsonrpc: "2.0", id: "ping", result: {} });
    } finally {
      await server.stop();
    }
  });

  it("rejects oversized JSON-RPC lines before parsing", async () => {
    const input = new PassThrough();
    const output = new PassThrough();
    const transport = new StdioTransport(input, output);
    transport.start(() => {
      throw new Error("handler should not receive oversized input");
    });

    input.write(`${" ".repeat(MCP_LIMITS.jsonRpcLineBytes + 1)}\n`);
    const [chunk] = await once(output, "data") as [Buffer];
    transport.stop();

    const response = JSON.parse(chunk.toString("utf8")) as { error?: { code?: number; message?: string } };
    expect(response.error).toMatchObject({ code: -32700 });
    expect(response.error?.message).toContain("exceeds");
  });
});

describe("serve --mcp --no-watch", () => {
  it("queries a checkpointed index from a read-only directory without creating project files", async () => {
    const { root, scratch, storage } = readonlyFixture();
    await indexProject(root);
    const target = databasePath(root);
    const bytes = fs.readFileSync(target);
    const entries = fs.readdirSync(storage);
    expect(entries).not.toContain("graph.db-wal");
    expect(entries).not.toContain("graph.db-shm");
    if (process.platform !== "win32") {
      fs.chmodSync(target, 0o444);
      fs.chmodSync(storage, 0o555);
      onTestFinished(() => {
        fs.chmodSync(storage, 0o755);
        fs.chmodSync(target, 0o644);
      });
    }

    const responses = serveReadonly(root, scratch, [
      ["mdgraph_status", {}],
      ["mdgraph_search", { query: "Snapshotword" }],
      ["mdgraph_context", { query: "Snapshotword" }],
      ["mdgraph_node", { query: "index.md" }],
      ["mdgraph_trace", { from: "index.md", to: "guide.md" }]
    ]);
    expect(responses.map((response) => response.error)).toEqual(Array(5).fill(undefined));
    expect(responses[0]?.result?.structuredContent).toMatchObject({ indexed: true, counts: { documents: 2 } });
    expect(responses[0]?.result?.structuredContent).not.toHaveProperty("watchHealth");
    expect(responses[1]?.result?.structuredContent).toMatchObject({ results: [expect.objectContaining({ document: expect.objectContaining({ path: "index.md" }) })] });
    expect(responses[2]?.result?.structuredContent).toHaveProperty("context.items.0");
    expect(responses[3]?.result?.structuredContent).toHaveProperty("node.label");
    expect(responses[4]?.result?.structuredContent).toHaveProperty("trace");
    expect(fs.readFileSync(target)).toEqual(bytes);
    expect(fs.readdirSync(storage)).toEqual(entries);
  });

  it("returns the same preferred evidence and anchored traversal in the CLI and stdio tools", async () => {
    const { root, scratch } = readonlyFixture();
    fs.writeFileSync(path.join(root, "guide.md"), [
      "---", "type: runbook", "---", "# Guide", "", "## Setup", "",
      "Follow the [recovery procedure](#recovery).", "", "## Recovery", "",
      "For Snapshotword, restart the watcher.", ""
    ].join("\n"));
    await indexProject(root);

    function cli(...args: string[]) {
      const run = spawnSync(process.execPath, [path.resolve("dist/bin/mdgraph.js"), ...args, "--path", root, "--json"], {
        encoding: "utf8", timeout: 5000
      });
      expect(run.status, run.stderr).toBe(0);
      return JSON.parse(run.stdout);
    }

    const context = cli("context", "Snapshotword", "--prefer-type", "runbook");
    const node = cli("node", "guide.md#setup", "--direction", "out", "--depth", "1");
    expect(context.items[0]).toMatchObject({ path: "guide.md", content: expect.stringContaining("restart the watcher") });
    expect(node.traversal.paths).toContainEqual({ steps: [expect.objectContaining({
      fromLabel: "guide.md#setup", toLabel: "guide.md#recovery", edgeKind: "LINKS_TO", provenance: "markdown_link"
    })] });

    const responses = serveReadonly(root, scratch, [
      ["mdgraph_context", { query: "Snapshotword", preferType: "runbook", maxChars: context.maxChars }],
      ["mdgraph_node", { query: "guide.md#setup", direction: "out", depth: 1 }]
    ]);
    expect(responses[0].result?.structuredContent).toHaveProperty("context.items", context.items);
    expect(responses[1].result?.structuredContent).toHaveProperty("node", node);
  });

  it("reads committed changes from a live WAL without modifying source files", async () => {
    const { root, scratch, storage } = readonlyFixture();
    await indexProject(root);
    const target = databasePath(root);
    const writer = createDatabase(target);
    try {
      writer.exec("PRAGMA wal_autocheckpoint = 0; UPDATE documents SET title = 'Committed in WAL' WHERE path = 'index.md';");
      const filenames = fs.readdirSync(storage);
      expect(filenames).toContain("graph.db-wal");
      expect(filenames).toContain("graph.db-shm");
      writer.exec("BEGIN; UPDATE documents SET title = 'Still uncommitted' WHERE path = 'index.md';");
      const sourceState = () => fs.readdirSync(storage).map((name) => {
        const filename = path.join(storage, name);
        const { ino, size, mtimeNs, ctimeNs } = fs.statSync(filename, { bigint: true });
        // SQLite byte-range locks prevent a raw read of the live WAL index on Windows.
        const bytes = name === "graph.db-shm" && process.platform === "win32" ? undefined : fs.readFileSync(filename);
        return { name, ino, size, mtimeNs, ctimeNs, bytes };
      });
      const before = sourceState();
      const responses = serveReadonly(root, scratch, [["mdgraph_node", { query: "index.md" }]]);
      expect(responses[0]?.result?.structuredContent).toHaveProperty("node.label", "Committed in WAL");
      expect(sourceState()).toEqual(before);
      writer.exec("ROLLBACK");
    } finally {
      writer.close();
    }
  });

  it("reads legacy FTS and JSON vectors without migrating and gives recovery for a missing search table", async () => {
    const { root, scratch } = readonlyFixture();
    await indexProject(root);
    const target = databasePath(root);
    const writer = createDatabase(target);
    try {
      writer.exec(`
        DROP TABLE schema_metadata;
        DROP TABLE chunks_fts;
        CREATE VIRTUAL TABLE chunks_fts USING fts5(content);
        INSERT INTO chunks_fts(rowid, content) SELECT rowid, content FROM chunks;
        ALTER TABLE chunk_vectors RENAME COLUMN vector_blob TO vector_json;
        INSERT INTO chunk_vectors
          SELECT id, 'local-hash', 'legacy', 2, '[1,0]', '2026-01-01' FROM chunks LIMIT 1;
      `);
    } finally {
      writer.close();
    }
    const before = fs.readFileSync(target);
    const results = serveReadonly(root, scratch, [["mdgraph_status", {}], ["mdgraph_search", { query: "Snapshotword" }]]);
    expect(results[0]?.result?.structuredContent).toMatchObject({ indexed: true, counts: { vectors: 1 } });
    expect(results[1]?.result?.structuredContent).toHaveProperty("results.0");

    const opened = openReadOnlyDatabase(root);
    const repository = new GraphRepository(opened);
    try {
      expect(repository.searchSemanticChunks([1, 0], "local-hash", "legacy", 1)).toHaveLength(1);
      opened.exec("PRAGMA query_only = OFF");
      expect(() => opened.exec("DELETE FROM documents")).toThrow(/readonly database/);
    } finally {
      repository.close();
    }
    expect(fs.readFileSync(target)).toEqual(before);

    const incomplete = createDatabase(target);
    try {
      incomplete.exec("DROP TABLE chunks_fts");
    } finally {
      incomplete.close();
    }
    const recovery = serveReadonly(root, scratch, [["mdgraph_status", {}], ["mdgraph_search", { query: "Snapshotword" }]]);
    expect(recovery[0]?.result?.structuredContent).toMatchObject({ indexed: true });
    expect(recovery[1]?.error?.message).toContain("mdgraph index --path <copy>");
  });
});

function readonlyFixture() {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "mdgraph-mcp-readonly-test-"));
  const root = path.join(directory, process.platform === "win32" ? "project #copy" : "project #copy?");
  const scratch = path.join(directory, "temp");
  fs.mkdirSync(root);
  fs.mkdirSync(scratch);
  onTestFinished(() => fs.rmSync(directory, { recursive: true, force: true }));
  fs.writeFileSync(path.join(root, "index.md"), "# Snapshotword\n\nRead a [guide](guide.md).\n");
  fs.writeFileSync(path.join(root, "guide.md"), "# Guide\n\nInstructions for readers.\n");
  return { root, scratch, storage: path.dirname(databasePath(root)) };
}

function serveReadonly(root: string, scratch: string, calls: Array<[string, Record<string, unknown>]>) {
  const requests = [
    { jsonrpc: "2.0", id: 0, method: "initialize", params: {} },
    ...calls.map(([name, args], i) => ({ jsonrpc: "2.0", id: i + 1, method: "tools/call", params: { name, arguments: args } }))
  ];
  const run = spawnSync(process.execPath, [path.resolve("dist/bin/mdgraph.js"), "serve", "--mcp", "--no-watch", "--path", root], {
    env: { ...process.env, TMPDIR: scratch, TMP: scratch, TEMP: scratch },
    input: requests.map((request) => JSON.stringify(request) + "\n").join(""),
    encoding: "utf8",
    timeout: 5000
  });
  expect(run.status, run.stderr || String(run.error ?? "")).toBe(0);
  const responses = run.stdout.trim().split("\n").map((line) => JSON.parse(line) as {
    id: number;
    result?: { structuredContent?: unknown };
    error?: { message: string };
  });
  expect(responses.find(({ id }) => id === 0)?.error).toBeUndefined();
  expect(fs.readdirSync(scratch)).toEqual([]);
  return calls.map((_, i) => {
    const response = responses.find(({ id }) => id === i + 1);
    expect(response).toBeDefined();
    return response!;
  });
}
