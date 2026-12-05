import { copyFileSync, mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { globSync } from "tinyglobby";

const root = dirname(dirname(fileURLToPath(import.meta.url)));
const assets = [
  ["src/db/schema.sql", "dist/db/schema.sql"]
];

for (const [from, to] of assets) {
  const target = join(root, to);
  mkdirSync(dirname(target), { recursive: true });
  copyFileSync(join(root, from), target);
}

// npm packs from the current worktree, where dist can contain output from older builds.
const sources = globSync("**/*.ts", { cwd: join(root, "src") }).sort();
const publishFiles = sources.flatMap((source) => {
  const basename = source.slice(0, -".ts".length);
  return [`${basename}.js`, `${basename}.d.ts`];
});
for (const [, target] of assets) publishFiles.push(target.slice("dist/".length));
const rules = ["*", "!*/", ...publishFiles.map((file) => `!/${file}`)];
writeFileSync(join(root, "dist", ".npmignore"), rules.join("\n") + "\n");
