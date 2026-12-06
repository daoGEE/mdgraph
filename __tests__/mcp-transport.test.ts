import { once } from "node:events";
import { PassThrough } from "node:stream";
import { describe, expect, it } from "vitest";
import { MCP_LIMITS } from "../src/config/limits.js";
import { StdioTransport } from "../src/mcp/transport.js";

describe("StdioTransport", () => {
  it("reports parse error for malformed JSON", async () => {
    const input = new PassThrough();
    const output = new PassThrough();
    const transport = new StdioTransport(input, output);
    transport.start(() => {
      throw new Error("handler should not run for invalid JSON");
    });

    input.write("{not-json\n");
    const [chunk] = await once(output, "data") as [Buffer];
    transport.stop();

    expect(JSON.parse(chunk.toString("utf8"))).toMatchObject({
      jsonrpc: "2.0",
      id: null,
      error: { code: -32700 }
    });
  });

  it("reports invalid request for non-JSON-RPC payloads", async () => {
    const input = new PassThrough();
    const output = new PassThrough();
    const transport = new StdioTransport(input, output);
    transport.start(() => {
      throw new Error("handler should not run for invalid request");
    });

    input.write('{"hello":"world"}\n');
    const [chunk] = await once(output, "data") as [Buffer];
    transport.stop();

    expect(JSON.parse(chunk.toString("utf8"))).toMatchObject({
      jsonrpc: "2.0",
      id: null,
      error: { code: -32600 }
    });
  });

  it("rejects oversized JSON-RPC input lines", async () => {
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
