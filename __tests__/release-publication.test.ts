import { execFileSync, spawnSync } from "node:child_process";
import { copyFileSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterAll, beforeAll, expect, it } from "vitest";

const pkg = JSON.parse(readFileSync("package.json", "utf8"));
const manifest = JSON.parse(readFileSync("server.json", "utf8"));

const fixture = mkdtempSync(join(tmpdir(), "mdgraph-release-repo-"));
const script = resolve("scripts/release.mjs");

beforeAll(() => {
  for (const file of ["package.json", "package-lock.json", "server.json"]) {
    copyFileSync(file, join(fixture, file));
  }
  execFileSync("git", ["init", "--quiet"], { cwd: fixture });
  execFileSync("git", ["-c", "user.name=Test", "-c", "user.email=test@example.org",
    "-c", "commit.gpgsign=false", "commit", "--quiet", "--allow-empty", "-m", "release fixture"], { cwd: fixture });
});

afterAll(() => rmSync(fixture, { recursive: true, force: true }));

// Run the same probe that controls the write step in Actions. Only replace HTTP.
function probe(platform: string, status: number, body: unknown) {
  const output = join(fixture, "output");
  writeFileSync(output, "");
  const preload = `globalThis.fetch = async () => Response.json(${JSON.stringify(body)}, {status: ${status}})`;
  const result = spawnSync(process.execPath, [
    "--import", `data:text/javascript,${encodeURIComponent(preload)}`,
    script, "probe", platform,
  ], {
    cwd: fixture,
    encoding: "utf8",
    env: { ...process.env, GITHUB_REF_NAME: `v${pkg.version}`, GITHUB_OUTPUT: output },
  });
  return { status: result.status, error: result.stderr, output: readFileSync(output, "utf8").trim() };
}

it("publishes an absent version and reuses a matching MCP publication", () => {
  expect(probe("npm", 404, {})).toMatchObject({ status: 0, output: "exists=false" });
  const entry = { server: manifest, _meta: { "io.modelcontextprotocol.registry/official": { status: "active" } } };
  expect(probe("mcp", 200, entry)).toMatchObject({ status: 0, output: "exists=true" });
});

it("does not authorize publishing after a failed lookup or a conflicting immutable version", () => {
  for (const result of [
    probe("npm", 403, {}),
    probe("npm", 200, { ...pkg, gitHead: "another-commit" }),
    probe("mcp", 200, { server: { ...manifest, packages: [] } }),
  ]) {
    expect(result.status).toBe(1);
    expect(result.output).toBe("");
    expect(result.error).toMatch(/HTTP 403|different commit|install targets differ/);
  }
});
