import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { appendFileSync, readFileSync } from "node:fs";
import { setTimeout as sleep } from "node:timers/promises";

const jsonFile = (path) => JSON.parse(readFileSync(path, "utf8"));
const pkg = jsonFile("package.json");
const lock = jsonFile("package-lock.json");
const manifest = jsonFile("server.json");
const { name, version, mcpName } = pkg;
const tag = `v${version}`;
const prerelease = version.split("+")[0].includes("-");
const channel = prerelease ? "next" : "latest";
const sha = execFileSync("git", ["rev-parse", "HEAD"], { encoding: "utf8" }).trim();
const repo = process.env.GITHUB_REPOSITORY;
const npmURL = `https://registry.npmjs.org/${encodeURIComponent(name)}`;
const mcpURL = `https://registry.modelcontextprotocol.io/v0.1/servers/${encodeURIComponent(mcpName)}/versions`;
const githubURL = `https://api.github.com/repos/${repo}`;

assert.equal(process.env.GITHUB_REF_NAME, tag, "Release tag must match package.json");
assert.equal(lock.version, version, "package-lock.json version");
assert.equal(lock.packages[""].version, version, "package-lock.json root package version");
assert.equal(manifest.name, mcpName, "MCP server name must match npm mcpName");
assert.equal(manifest.version, version, "MCP entry version");
const npmPackages = manifest.packages.filter((p) => p.registryType === "npm");
assert.ok(npmPackages.some((p) => p.identifier === name), "MCP entry must install the npm package");
for (const p of npmPackages.filter((p) => p.identifier === name)) {
  assert.equal(p.version, version, "MCP install target version");
}

function releaseNotes() {
  const sections = readFileSync("CHANGELOG.md", "utf8").replaceAll("\r\n", "\n").split(/^## /m);
  const section = sections.find((s) => s.startsWith(`${version} - `));
  const notes = section?.split("\n").slice(1).join("\n").trim();
  assert.ok(notes, `Add release notes under "## ${version} - YYYY-MM-DD" in CHANGELOG.md before tagging`);
  return `${notes}\n\n[npm ${version}](https://www.npmjs.com/package/${name}/v/${version}) · [MCP Registry ${version}](${mcpURL}/${version})`;
}

// Only a public 404 means that a version is absent. Network or permission
// failures must never turn a lookup into a publish decision.
async function get(url, binary = false) {
  const headers = { "user-agent": "mdgraph-release", "cache-control": "no-cache" };
  if (new URL(url).origin === "https://api.github.com" && process.env.GH_TOKEN) {
    headers.authorization = `Bearer ${process.env.GH_TOKEN}`;
  }
  for (let attempt = 1; ; attempt++) {
    let response;
    try {
      response = await fetch(url, { headers, signal: AbortSignal.timeout(20000) });
      if (response.status === 404) return null;
      if (response.ok) return binary ? Buffer.from(await response.arrayBuffer()) : await response.json();
    } catch (error) {
      if (attempt === 4) throw error;
    }
    if (response && !response.ok) {
      const transient = response.status === 429 || response.status >= 500;
      if (!transient || attempt === 4) throw new Error(`GET ${url}: HTTP ${response.status}`);
    }
    console.log(`Retrying GET ${url} after attempt ${attempt}`);
    await sleep(attempt * 2000);
  }
}

async function npm(versionOrChannel, checkTarball) {
  const data = await get(`${npmURL}/${versionOrChannel}`);
  if (!data || (versionOrChannel === channel && data.version !== version)) return false;
  assert.equal(data.name, name);
  assert.equal(data.version, version);
  assert.equal(data.mcpName, mcpName);
  assert.equal(data.gitHead, sha, `Existing ${name}@${version} was published from a different commit`);
  if (checkTarball) {
    const tarball = await get(data.dist.tarball, true);
    if (!tarball) return false;
    assert.equal(`sha512-${createHash("sha512").update(tarball).digest("base64")}`, data.dist.integrity);
  }
  return true;
}

async function mcp(versionOrChannel) {
  const entry = await get(`${mcpURL}/${versionOrChannel}`);
  if (!entry || (versionOrChannel === "latest" && entry.server.version !== version)) return false;
  assert.equal(entry.server.name, mcpName);
  assert.equal(entry.server.version, version);
  assert.deepEqual(entry.server.packages, manifest.packages, "Existing MCP install targets differ from server.json");
  assert.equal(entry._meta["io.modelcontextprotocol.registry/official"].status, "active");
  return true;
}

async function github(latest) {
  const path = latest ? "latest" : `tags/${encodeURIComponent(tag)}`;
  const release = await get(`${githubURL}/releases/${path}`);
  if (!release || (latest && release.tag_name !== tag)) return false;
  assert.equal(release.tag_name, tag);
  assert.equal(release.draft, false, `Publish the existing draft for ${tag} before retrying`);
  assert.equal(release.prerelease, prerelease);
  return true;
}

async function checkTag() {
  const commit = await get(`${githubURL}/commits/${encodeURIComponent("refs/tags/" + tag)}`);
  assert.equal(commit?.sha, sha, `Remote tag ${tag} must point to checked-out commit ${sha}`);
}

const exact = {
  npm: () => npm(version, false),
  mcp: () => mcp(version),
  github: () => github(false),
};

async function waitFor(label, check) {
  const deadline = Date.now() + 10 * 60_000;
  do {
    if (await check()) {
      console.log(`${label} verified for ${tag}`);
      return;
    }
    console.log(`Waiting for ${label} to serve ${tag}`);
    await sleep(10_000);
  } while (Date.now() < deadline);
  throw new Error(`Timed out waiting for ${label}. Check the public entry and re-run the failed job.`);
}

const [command, platform] = process.argv.slice(2);
switch (command) {
  case "prepare":
    releaseNotes();
    await checkTag();
    appendFileSync(process.env.GITHUB_ENV, `NPM_CHANNEL=${channel}\n`);
    break;
  case "notes":
    console.log(releaseNotes());
    break;
  case "probe": {
    if (platform === "github") await checkTag();
    const exists = await exact[platform]();
    console.log(`${platform} ${version}: ${exists ? "already published and verified" : "available to publish"}`);
    appendFileSync(process.env.GITHUB_OUTPUT, `exists=${exists}\n`);
    break;
  }
  case "wait":
    await waitFor(platform, platform === "npm" ? () => npm(version, true) : exact[platform]);
    break;
  case "verify":
    await checkTag();
    for (const [label, check] of Object.entries(exact)) await waitFor(label, check);
    await waitFor(`npm ${channel}`, () => npm(channel, false));
    if (!prerelease) {
      await waitFor("MCP Registry latest", () => mcp("latest"));
      await waitFor("GitHub latest", () => github(true));
    }
    if (process.env.GITHUB_STEP_SUMMARY) {
      appendFileSync(process.env.GITHUB_STEP_SUMMARY, `Verified ${tag} at \`${sha}\` on [npm](https://www.npmjs.com/package/${name}/v/${version}), [MCP Registry](${mcpURL}/${version}), and [GitHub](https://github.com/${repo}/releases/tag/${tag}).\n`);
    }
    break;
  default:
    throw new Error(`Unknown release command: ${command}`);
}
