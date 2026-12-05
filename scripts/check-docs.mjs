import fs from "node:fs";
import path from "node:path";
import { unified } from "unified";
import remarkParse from "remark-parse";
import remarkGfm from "remark-gfm";

const repoRoot = path.resolve(import.meta.dirname, "..");
const markdownFiles = [
  "README.md",
  "README-ZH.md",
  "CHANGELOG.md",
  "CONTRIBUTING.md",
  "SECURITY.md",
  "AGENTS.md",
  ...listMarkdownFiles(".github"),
  ...listMarkdownFiles("agent-pack"),
  ...listMarkdownFiles("docs/EN"),
  ...listMarkdownFiles("docs/ZH"),
  ...listMarkdownFiles("wiki")
].sort();
const parser = unified().use(remarkParse).use(remarkGfm);
const documents = new Map();
const errors = [];

for (const relativeFile of markdownFiles) {
  const absoluteFile = path.join(repoRoot, relativeFile);
  for (const rawTarget of readMarkdown(absoluteFile).targets) {
    if (/^(?:[a-z][a-z0-9+.-]*:|\/\/)/iu.test(rawTarget)) {
      continue;
    }

    const hashIndex = rawTarget.indexOf("#");
    const encodedPath = hashIndex >= 0 ? rawTarget.slice(0, hashIndex) : rawTarget;
    const encodedAnchor = hashIndex >= 0 ? rawTarget.slice(hashIndex + 1) : "";
    let decodedPath;
    let decodedAnchor;
    try {
      decodedPath = decodeURIComponent(encodedPath);
      decodedAnchor = decodeURIComponent(encodedAnchor).toLowerCase();
    } catch {
      errors.push(`${relativeFile}: invalid percent-encoding in link ${rawTarget}`);
      continue;
    }

    const targetFile = decodedPath.length > 0
      ? decodedPath.startsWith("/")
        ? path.resolve(repoRoot, decodedPath.slice(1))
        : path.resolve(path.dirname(absoluteFile), decodedPath)
      : absoluteFile;
    if (!isInsideRepository(targetFile) || !fs.existsSync(targetFile)) {
      errors.push(`${relativeFile}: missing relative link target ${rawTarget}`);
      continue;
    }

    if (decodedAnchor && path.extname(targetFile).toLowerCase() === ".md") {
      const { headings } = readMarkdown(targetFile);
      if (!headings.has(decodedAnchor)) {
        errors.push(`${relativeFile}: missing Markdown heading #${decodedAnchor} in ${path.relative(repoRoot, targetFile)}`);
      }
    }
  }
}

if (errors.length > 0) {
  throw new Error(`Public documentation check failed:\n${errors.join("\n")}`);
}

console.log(`Checked ${markdownFiles.length} public Markdown files and their relative links.`);

function listMarkdownFiles(relativeDirectory) {
  const absoluteDirectory = path.join(repoRoot, relativeDirectory);
  const files = [];
  for (const entry of fs.readdirSync(absoluteDirectory, { withFileTypes: true })) {
    const relativePath = path.posix.join(relativeDirectory, entry.name);
    if (entry.isDirectory()) {
      files.push(...listMarkdownFiles(relativePath));
    } else if (entry.isFile() && entry.name.endsWith(".md")) {
      files.push(relativePath);
    }
  }
  return files;
}

function isInsideRepository(targetPath) {
  const relativePath = path.relative(repoRoot, targetPath);
  return relativePath === "" || (relativePath !== ".." && !relativePath.startsWith(`..${path.sep}`) && !path.isAbsolute(relativePath));
}

function readMarkdown(absoluteFile) {
  if (documents.has(absoluteFile)) return documents.get(absoluteFile);
  const tree = parser.parse(fs.readFileSync(absoluteFile, "utf8"));
  const headings = new Set();
  const targets = [];
  function collect(node) {
    if (node.type === "heading") {
      const base = githubHeadingSlug(headingText(node));
      let slug = base;
      for (let suffix = 1; headings.has(slug); suffix++) slug = `${base}-${suffix}`;
      headings.add(slug);
    }
    if (node.type === "link" || node.type === "image" || node.type === "definition") {
      targets.push(node.url);
    }
    node.children?.forEach(collect);
  }
  collect(tree);
  const document = { headings, targets };
  documents.set(absoluteFile, document);
  return document;
}

function headingText(node) {
  if (node.type === "html") return "";
  return node.value ?? node.alt ?? node.children?.map(headingText).join("") ?? "";
}

function githubHeadingSlug(heading) {
  return heading
    .toLowerCase()
    .replace(/[^\p{L}\p{M}\p{N}\s_-]/gu, "")
    .trim()
    .replace(/\s+/gu, "-");
}
