import fs from "node:fs";
import path from "node:path";
import { computeStatusFreshness, type StatusFreshness } from "../analysis/status-freshness.js";
import { MCP_LIMITS } from "../config/limits.js";
import { databasePath, loadConfig } from "../config/load-config.js";
import { openExistingDatabase } from "../db/connection.js";
import { GraphRepository, type NodeRecord, type StatusCounts } from "../db/repositories.js";
import {
  CONTEXT_PACKING_STRATEGIES,
  buildContext,
  buildContextAsync,
  type ContextAutoMode,
  type ContextPackingStrategy,
  type ContextResult
} from "../query/context-builder.js";
import { buildKnowledgeCard, formatKnowledgeCard, type KnowledgeCard } from "../query/knowledge-card.js";
import { formatAmbiguousNodeQuery } from "../query/node-resolution.js";
import {
  formatNodeTraversal,
  readTraversalOptions,
  TRAVERSAL_DIRECTIONS,
  traverseNode,
  type NodeTraversal
} from "../query/node-traversal.js";
import { explainSearchGraphAsync, searchGraph } from "../query/search.js";
import { traceNodes, type TraceResult } from "../query/trace.js";
import { DOCUMENT_KINDS, isDocumentKind, type DocumentKind, type MDGraphConfig, type SearchResult } from "../types.js";
import { assertProjectFilesInsideRoot, isPathInsideOrEqual } from "../utils/path-safety.js";
import type { WatchHealthSnapshot } from "../watcher/watch-health.js";

export interface McpToolDefinition {
  name: string;
  description: string;
  inputSchema: {
    type: "object";
    properties: Record<string, unknown>;
    required?: string[];
    additionalProperties: boolean;
  };
}

export interface McpToolResult {
  content: Array<{ type: "text"; text: string }>;
  structuredContent?: unknown;
  isError?: boolean;
}

export class McpInputError extends Error {
  name = "McpInputError";
}

export const tools: McpToolDefinition[] = [
  {
    name: "mdgraph_search",
    description: "Search indexed Markdown documents, sections, and entities. Use before grep/read_file for docs keyword, entity, path, command, config key, API route, or error-code lookup. Fall back to raw search only for exact text not found in MDGraph or when the index is unavailable/stale for the task.",
    inputSchema: {
      type: "object",
      additionalProperties: false,
      required: ["query"],
      properties: {
        query: { type: "string", description: "Search query, keyword, or entity name." },
        limit: { type: "number", description: "Maximum result count." },
        projectPath: { type: "string", description: "Optional project root inside the served root. Defaults to server cwd." }
      }
    }
  },
  {
    name: "mdgraph_context",
    description: "PRIMARY documentation tool. Build an explainable task-start documentation brief for architecture, roadmap, CLI/MCP contract, release, runbook, ADR, source-ref, or other cross-document questions. Use first before reading multiple Markdown docs manually.",
    inputSchema: {
      type: "object",
      additionalProperties: false,
      required: ["query"],
      properties: {
        query: { type: "string", description: "Question or topic to gather document context for." },
        knownFiles: {
          type: "array",
          items: { type: "string" },
          description: "Optional project-relative documents, path#anchor sections, or source paths. Document hints retrieve body sections under the shared character budget."
        },
        maxChars: { type: "number", description: "Optional character budget for the returned context package." },
        packingStrategy: {
          type: "string",
          enum: [...CONTEXT_PACKING_STRATEGIES],
          description: "Optional context packing strategy. Defaults to the compatibility document round-robin strategy."
        },
        preferType: {
          type: "string",
          enum: [...DOCUMENT_KINDS],
          description: "Optional document type to prefer in context ranking."
        },
        projectPath: { type: "string", description: "Optional project root inside the served root. Defaults to server cwd." }
      }
    }
  },
  {
    name: "mdgraph_node",
    description: "Show details for a known document, section anchor, entity, source reference, chunk, or graph id after search/context narrows the target. Supply direction, depth, or limit to include graph traversal.",
    inputSchema: {
      type: "object",
      additionalProperties: false,
      required: ["query"],
      properties: {
        query: { type: "string", description: "Document title/path, entity name, source path, or graph node id." },
        direction: { type: "string", enum: [...TRAVERSAL_DIRECTIONS], description: "Traverse incoming or outgoing edges. Defaults to in when traversal is requested." },
        depth: { type: "integer", minimum: 1, maximum: Number.MAX_SAFE_INTEGER, description: "Traverse up to this many edges. Defaults to 1." },
        limit: { type: "integer", minimum: 1, maximum: Number.MAX_SAFE_INTEGER, description: "Maximum number of traversal results. Defaults to 50." },
        projectPath: { type: "string", description: "Optional project root inside the served root. Defaults to server cwd." }
      }
    }
  },
  {
    name: "mdgraph_trace",
    description: "Trace an explainable relationship path between two indexed documents, entities, or source references.",
    inputSchema: {
      type: "object",
      additionalProperties: false,
      required: ["from", "to"],
      properties: {
        from: { type: "string", description: "Start document, entity, source path, or node id." },
        to: { type: "string", description: "End document, entity, source path, or node id." },
        depth: { type: "number", description: "Maximum graph depth. Defaults to 6." },
        projectPath: { type: "string", description: "Optional project root inside the served root. Defaults to server cwd." }
      }
    }
  },
  {
    name: "mdgraph_status",
    description: "Show whether the MDGraph index is available, plus graph counts and database path. Use first when index availability is unclear.",
    inputSchema: {
      type: "object",
      additionalProperties: false,
      properties: {
        projectPath: { type: "string", description: "Optional project root inside the served root. Defaults to server cwd." }
      }
    }
  }
];

export class ToolHandler {
  private readonly defaultProjectRoot: string;
  private readonly boundProjectRoot: string;

  constructor(
    defaultProjectRoot = process.cwd(),
    boundProjectRoot = defaultProjectRoot,
    private readonly watchHealthProvider?: (projectRoot: string) => WatchHealthSnapshot | undefined,
    private readonly openIndex = openExistingDatabase
  ) {
    this.boundProjectRoot = fs.realpathSync(validatedProjectRoot(path.resolve(boundProjectRoot)));
    this.defaultProjectRoot = validatedProjectRoot(path.resolve(defaultProjectRoot));
    assertProjectFilesInsideRoot(this.boundProjectRoot, this.defaultProjectRoot);
    if (!isPathInsideOrEqual(this.boundProjectRoot, fs.realpathSync(this.defaultProjectRoot))) {
      throw new McpInputError(`Default project root must stay inside served root: ${this.boundProjectRoot}`);
    }
  }

  getTools(): McpToolDefinition[] {
    return tools;
  }

  execute(name: string, args: Record<string, unknown> = {}): McpToolResult {
    const projectRoot = resolveProjectRoot(args.projectPath, this.defaultProjectRoot, this.boundProjectRoot);

    if (name === "mdgraph_status") {
      const watchHealth = this.watchHealthProvider?.(projectRoot);
      if (!hasIndex(projectRoot)) {
        return textResult(unindexedMessage(projectRoot), { projectRoot, indexed: false, ...(watchHealth ? { watchHealth } : {}) });
      }
      return this.withRepository(projectRoot, (repository) => {
        const counts = repository.counts();
        const freshness = safeFreshness(projectRoot, repository);
        return textResult(
          formatStatus(projectRoot, counts, freshness, watchHealth),
          { projectRoot, indexed: true, counts, freshness, ...(watchHealth ? { watchHealth } : {}) }
        );
      });
    }

    if (!hasIndex(projectRoot)) {
      return textResult(unindexedMessage(projectRoot), { projectRoot, indexed: false });
    }

    switch (name) {
      case "mdgraph_search":
        return this.withRepository(projectRoot, (repository) => {
          const config = loadConfig(projectRoot);
          const query = requiredString(args.query, "query");
          const counts = repository.counts();
          const hasManualLimit = args.limit !== undefined && args.limit !== null;
          const autoMode = agentSearchMode(config, counts, query);
          const limit = hasManualLimit ? optionalBoundedPositiveInteger(args.limit, config.search.defaultLimit, "limit", MCP_LIMITS.searchLimit) : autoMode.limit;
          const results = searchGraph(repository, config, query, limit);
          const mode = hasManualLimit ? { name: "manual" as const, limit, reason: "explicit limit argument" } : autoMode;
          const freshness = safeFreshness(projectRoot, repository, config);
          return withFreshnessNotice(textResult(formatSearch(results), { projectRoot, query, mode, results }), freshness);
        });
      case "mdgraph_context":
        return this.withRepository(projectRoot, (repository) => {
          const config = loadConfig(projectRoot);
          const query = requiredString(args.query, "query");
          const knownFiles = optionalStringArray(args.knownFiles, "knownFiles");
          const hasManualMaxChars = args.maxChars !== undefined && args.maxChars !== null;
          const requestedMaxChars = optionalBoundedPositiveInteger(args.maxChars, config.search.maxContextChars, "maxChars", MCP_LIMITS.contextMaxChars);
          const packingStrategy = optionalContextPackingStrategy(args.packingStrategy);
          const preferType = optionalPreferredDocumentType(args.preferType);
          const mode = agentContextMode(config, repository.counts(), query, knownFiles, hasManualMaxChars ? requestedMaxChars : undefined);
          const context = buildContext(repository, config, query, {
            knownFiles,
            maxChars: mode.maxChars,
            searchLimit: mode.searchLimit,
            maxDepth: mode.maxDepth,
            mode,
            packingStrategy,
            preferType
          });
          const freshness = safeFreshness(projectRoot, repository, config);
          return withFreshnessNotice(textResult(formatContext(context), { projectRoot, context }), freshness);
        });
      case "mdgraph_node":
        return this.withRepository(projectRoot, (repository) => {
          const query = requiredString(args.query, "query");
          const traversalOptions = readNodeTraversalOptions(args);
          const resolution = repository.resolveNodeDetailed(query);
          const freshness = safeFreshness(projectRoot, repository);
          if (resolution.status === "not_found") {
            return withFreshnessNotice(textResult(`Node not found: ${query}`, { projectRoot, query, error: resolution.error, node: null }), freshness);
          }
          if (resolution.status === "ambiguous") {
            return withFreshnessNotice(textResult(formatAmbiguousNodeQuery(resolution), { projectRoot, query, error: resolution.error, candidates: resolution.candidates, node: null }), freshness);
          }
          const card = buildKnowledgeCard(repository, resolution.node);
          const traversal = traversalOptions ? traverseNode(repository, resolution.node, traversalOptions) : undefined;
          const node = {
            ...resolution.node,
            ...(card ? { card } : {}),
            ...(traversal ? { traversal } : {})
          };
          return withFreshnessNotice(textResult(formatNode(resolution.node, repository, card, traversal), { projectRoot, node }), freshness);
        });
      case "mdgraph_trace":
        return this.withRepository(projectRoot, (repository) => {
          const from = requiredString(args.from, "from");
          const to = requiredString(args.to, "to");
          const depth = optionalBoundedPositiveInteger(args.depth, 6, "depth", MCP_LIMITS.traceDepth);
          const trace = traceNodes(repository, from, to, depth);
          const freshness = safeFreshness(projectRoot, repository);
          return withFreshnessNotice(textResult(formatTrace(trace), { projectRoot, trace }), freshness);
        });
      default:
        return { ...textResult(`Unknown MDGraph tool: ${name}`, { name }), isError: true };
    }
  }

  async executeAsync(name: string, args: Record<string, unknown> = {}): Promise<McpToolResult> {
    if (name !== "mdgraph_search" && name !== "mdgraph_context") {
      return this.execute(name, args);
    }

    const projectRoot = resolveProjectRoot(args.projectPath, this.defaultProjectRoot, this.boundProjectRoot);
    if (!hasIndex(projectRoot)) {
      return textResult(unindexedMessage(projectRoot), { projectRoot, indexed: false });
    }

    if (name === "mdgraph_search") {
      return this.withRepositoryAsync(projectRoot, async (repository) => {
        const config = loadConfig(projectRoot);
        const query = requiredString(args.query, "query");
        const counts = repository.counts();
        const hasManualLimit = args.limit !== undefined && args.limit !== null;
        const autoMode = agentSearchMode(config, counts, query);
        const limit = hasManualLimit ? optionalBoundedPositiveInteger(args.limit, config.search.defaultLimit, "limit", MCP_LIMITS.searchLimit) : autoMode.limit;
        const explanation = await explainSearchGraphAsync(repository, config, query, limit);
        const mode = hasManualLimit ? { name: "manual" as const, limit, reason: "explicit limit argument" } : autoMode;
        const freshness = safeFreshness(projectRoot, repository, config);
        const structuredContent = {
          projectRoot,
          query,
          mode,
          results: explanation.results,
          ...(explanation.semanticDiagnostic ? { semanticDiagnostic: explanation.semanticDiagnostic } : {})
        };
        return withFreshnessNotice(
          textResult(withSemanticNotice(formatSearch(explanation.results), explanation.semanticDiagnostic), structuredContent),
          freshness
        );
      });
    }

    return this.withRepositoryAsync(projectRoot, async (repository) => {
      const config = loadConfig(projectRoot);
      const query = requiredString(args.query, "query");
      const knownFiles = optionalStringArray(args.knownFiles, "knownFiles");
      const hasManualMaxChars = args.maxChars !== undefined && args.maxChars !== null;
      const requestedMaxChars = optionalBoundedPositiveInteger(args.maxChars, config.search.maxContextChars, "maxChars", MCP_LIMITS.contextMaxChars);
      const packingStrategy = optionalContextPackingStrategy(args.packingStrategy);
      const preferType = optionalPreferredDocumentType(args.preferType);
      const mode = agentContextMode(config, repository.counts(), query, knownFiles, hasManualMaxChars ? requestedMaxChars : undefined);
      const context = await buildContextAsync(repository, config, query, {
        knownFiles,
        maxChars: mode.maxChars,
        searchLimit: mode.searchLimit,
        maxDepth: mode.maxDepth,
        mode,
        packingStrategy,
        preferType
      });
      const freshness = safeFreshness(projectRoot, repository, config);
      return withFreshnessNotice(
        textResult(withSemanticNotice(formatContext(context), context.semanticDiagnostic), { projectRoot, context }),
        freshness
      );
    });
  }

  private withRepository(projectRoot: string, fn: (repository: GraphRepository) => McpToolResult): McpToolResult {
    assertProjectFilesInsideRoot(this.boundProjectRoot, projectRoot);
    const repository = new GraphRepository(this.openIndex(projectRoot));
    try {
      return fn(repository);
    } catch (error) {
      throw indexReadError(error, projectRoot);
    } finally {
      repository.close();
    }
  }

  private async withRepositoryAsync(projectRoot: string, fn: (repository: GraphRepository) => Promise<McpToolResult>): Promise<McpToolResult> {
    assertProjectFilesInsideRoot(this.boundProjectRoot, projectRoot);
    const repository = new GraphRepository(this.openIndex(projectRoot));
    try {
      return await fn(repository);
    } catch (error) {
      throw indexReadError(error, projectRoot);
    } finally {
      repository.close();
    }
  }
}

function indexReadError(error: unknown, projectRoot: string): unknown {
  if (!(error instanceof Error) || (error as NodeJS.ErrnoException).code !== "ERR_SQLITE_ERROR") return error;
  if (error.message.includes("no such module: fts5")) {
    return new Error("SQLite FTS5 is unavailable. Run the MCP server with a Node.js build that has FTS5 enabled", { cause: error });
  }
  if (/no such (?:table|column):/.test(error.message)) {
    return new Error(`MDGraph index at ${projectRoot} lacks schema objects required by this query (${error.message}). Copy the Markdown and project configuration into a writable directory without the existing graph.db, run \`mdgraph index --path <copy>\`, then serve the new index`, { cause: error });
  }
  return error;
}

export function hasIndex(projectRoot: string): boolean {
  return fs.existsSync(databasePath(projectRoot));
}

function textResult(text: string, structuredContent?: unknown): McpToolResult {
  return {
    content: [{ type: "text", text }],
    structuredContent
  };
}

function withSemanticNotice(text: string, diagnostic: { message: string } | undefined): string {
  return diagnostic ? `Semantic search degraded: ${diagnostic.message}\n\n${text}` : text;
}

interface AgentSearchMode {
  name: "auto";
  limit: number;
  reason: string;
}

function formatStatus(
  projectRoot: string,
  counts: StatusCounts,
  freshness: StatusFreshness,
  watchHealth?: WatchHealthSnapshot
): string {
  const database = databasePath(projectRoot);
  const lines = [
    "MDGraph index status: active",
    `Project: ${projectRoot}`,
    `Database: ${database}`,
    `Freshness: ${freshness.state} - ${freshness.recommendation}`,
    freshness.lastIndexedAt ? `Last indexed: ${freshness.lastIndexedAt}` : "Last indexed: unavailable",
    freshness.issues?.length ? `Stale issues: ${freshness.issues.slice(0, 5).map((issue) => `${issue.path}:${issue.reason}`).join(", ")}` : "Stale issues: none",
    `Documents: ${counts.documents}`,
    `Sections: ${counts.sections}`,
    `Entities: ${counts.entities}`,
    `Source refs: ${counts.sourceRefs}`,
    `Edges: ${counts.edges}`,
    `Chunks: ${counts.chunks}`,
    `Vectors: ${counts.vectors}`
  ];
  if (watchHealth) {
    lines.push(
      `Watch health: ${watchHealth.state}${watchHealth.polling ? " (polling)" : ""}`,
      watchHealth.lastSuccessfulIndexAt ? `Watch last successful index: ${watchHealth.lastSuccessfulIndexAt}` : "Watch last successful index: unavailable",
      watchHealth.lastError ? `Watch last error: ${watchHealth.lastError.code}/${watchHealth.lastError.phase} - ${watchHealth.lastError.message}` : "Watch last error: none"
    );
  }
  return lines.join("\n");
}

function safeFreshness(projectRoot: string, repository: GraphRepository, config = tryLoadConfig(projectRoot)): StatusFreshness {
  if (!config) {
    return {
      state: "unknown",
      checkedAt: new Date().toISOString(),
      recommendation: "freshness check failed while loading .mdgraph/config.json; run `mdgraph status --freshness --json` or `mdgraph index` before relying on results"
    };
  }
  return computeStatusFreshness(projectRoot, config, repository);
}

function tryLoadConfig(projectRoot: string): MDGraphConfig | undefined {
  try {
    return loadConfig(projectRoot);
  } catch {
    return undefined;
  }
}

function withFreshnessNotice(result: McpToolResult, freshness: StatusFreshness): McpToolResult {
  const structuredContent = appendFreshnessStructuredContent(result.structuredContent, freshness);
  if (freshness.state === "fresh") {
    return structuredContent === result.structuredContent ? result : { ...result, structuredContent };
  }

  const relevantIssues = freshness.state === "stale"
    ? relevantFreshnessIssues(freshness.issues, structuredContent)
    : [];

  const [first, ...rest] = result.content;
  const warning = formatFreshnessNotice(freshness, relevantIssues);
  if (!first) {
    return {
      ...result,
      content: [{ type: "text", text: warning }],
      structuredContent
    };
  }

  return {
    ...result,
    content: [{ type: "text", text: `${warning}\n\n${first.text}` }, ...rest],
    structuredContent
  };
}

function appendFreshnessStructuredContent(structuredContent: unknown, freshness: StatusFreshness): unknown {
  if (!structuredContent || typeof structuredContent !== "object" || Array.isArray(structuredContent)) {
    return structuredContent;
  }
  return { ...structuredContent, freshness };
}

function formatFreshnessNotice(
  freshness: StatusFreshness,
  relevantIssues: Array<{ path: string; reason: "added" | "deleted" | "modified" }>
): string {
  if (freshness.state === "unknown") {
    return [
      `⚠️ MDGraph freshness warning — ${freshness.recommendation}.`,
      "Run `mdgraph status --freshness --json` or `mdgraph index` before relying on these results."
    ].join(" ").replace(/\.\./g, ".");
  }

  const relevantSummary = relevantIssues.length
    ? ` Returned paths touched after indexing: ${relevantIssues.slice(0, 5).map((issue) => `${issue.path}:${issue.reason}`).join(", ")}.`
    : "";
  const globalSummary = !relevantIssues.length && freshness.issues?.length
    ? ` Markdown changed elsewhere in the workspace: ${freshness.issues.slice(0, 5).map((issue) => `${issue.path}:${issue.reason}`).join(", ")}.`
    : "";
  const guidance = relevantIssues.length
    ? "Read those docs directly for live prose, or run `mdgraph index` / prefer default `mdgraph serve --mcp`."
    : "Run `mdgraph index` or prefer default `mdgraph serve --mcp` for live sessions before relying on relationship/ranking details.";
  return `⚠️ MDGraph freshness warning — ${freshness.recommendation}.${relevantSummary}${globalSummary} ${guidance}`.replace(/\.\./g, ".");
}

function relevantFreshnessIssues(
  issues: Array<{ path: string; reason: "added" | "deleted" | "modified" }> | undefined,
  structuredContent: unknown
): Array<{ path: string; reason: "added" | "deleted" | "modified" }> {
  if (!issues?.length) {
    return [];
  }
  const paths = referencedPaths(structuredContent);
  if (!paths.length) {
    return [];
  }
  const pathSet = new Set(paths);
  return issues.filter((issue) => pathSet.has(issue.path));
}

function referencedPaths(structuredContent: unknown): string[] {
  if (!structuredContent || typeof structuredContent !== "object" || Array.isArray(structuredContent)) {
    return [];
  }

  const record = structuredContent as Record<string, unknown>;
  if (Array.isArray(record.results)) {
    return [...new Set(record.results.flatMap((result) => {
      const documentPath = typeof (result as { document?: { path?: unknown } }).document?.path === "string"
        ? (result as { document: { path: string } }).document.path
        : undefined;
      return documentPath ? [documentPath] : [];
    }))];
  }

  const contextItems = (record.context as { items?: Array<{ path?: unknown }> } | undefined)?.items;
  if (Array.isArray(contextItems)) {
    return [...new Set(contextItems.flatMap((item) => typeof item.path === "string" ? [item.path] : []))];
  }

  const nodePath = (record.node as { data?: { path?: unknown } } | undefined)?.data?.path;
  if (typeof nodePath === "string") {
    return [nodePath];
  }

  return [];
}

function agentSearchMode(config: MDGraphConfig, counts: StatusCounts, query: string): AgentSearchMode {
  const wordCount = query.split(/\s+/).filter(Boolean).length;
  const reasons = ["config default"];
  let limit = config.search.defaultLimit;
  if (wordCount > 6 || query.length > 80) {
    limit += Math.ceil(config.search.defaultLimit / 2);
    reasons.push("multi-term task query");
  }
  if (counts.documents >= 1000) {
    limit += config.search.defaultLimit;
    reasons.push("large index");
  } else if (counts.documents >= 100) {
    limit += Math.ceil(config.search.defaultLimit / 2);
    reasons.push("medium index");
  }

  return {
    name: "auto",
    limit: Math.min(24, Math.max(4, limit)),
    reason: reasons.join("; ")
  };
}

function agentContextMode(
  config: MDGraphConfig,
  counts: StatusCounts,
  query: string,
  knownFiles: string[],
  requestedMaxChars: number | undefined
): ContextAutoMode {
  const searchMode = agentSearchMode(config, counts, query);
  const wordCount = query.split(/\s+/).filter(Boolean).length;
  const needsMoreDepth = knownFiles.length > 0 || wordCount > 6 || counts.documents >= 100;
  const maxDepth = Math.min(4, config.search.maxDepth + (needsMoreDepth ? 1 : 0));
  const maxChars = requestedMaxChars ?? Math.min(config.search.maxContextChars, needsMoreDepth ? config.search.maxContextChars : 16_000);
  return {
    name: "auto",
    searchLimit: searchMode.limit * 2,
    maxDepth,
    maxChars,
    reason: [searchMode.reason, requestedMaxChars ? "explicit character budget" : "auto character budget"].join("; ")
  };
}

function formatSearch(results: SearchResult[]): string {
  if (!results.length) {
    return "No MDGraph search results.";
  }
  return results.map((result, index) => {
    const location = result.section
      ? `${result.document.path}#${result.section.anchor}:${result.section.startLine}`
      : result.document.path;
    const entities = result.matchedEntities.length
      ? `\nMatched entities: ${result.matchedEntities.map((entity) => `${entity.name} (${entity.kind})`).join(", ")}`
      : "";
    return `${index + 1}. ${location}\nReason: ${result.reason}${entities}\n${trimBlock(result.content, 1200)}`;
  }).join("\n\n");
}

function formatContext(context: ContextResult): string {
  if (!context.items.length) {
    return "No MDGraph context found.";
  }
  const header = `Context for: ${context.query}\nBudget: ${context.usedChars}/${context.maxChars} chars`;
  const items = context.items.map((item, index) => {
    const line = item.lines ? `:${item.lines.start}` : "";
    const heading = item.heading ? `# ${item.heading}` : `# ${item.title}`;
    const entities = item.matchedEntities.length ? `\nMatched entities: ${item.matchedEntities.join(", ")}` : "";
    const sourceRefs = item.sourceRefs?.length ? `\nSource refs: ${item.sourceRefs.map((sourceRef) => `${sourceRef.path} (${sourceRef.edgeKind}/${sourceRef.provenance}, confidence ${sourceRef.confidence})`).join(", ")}` : "";
    const riskNotes = item.riskNotes?.length ? `\nRisk notes: ${item.riskNotes.join("; ")}` : "";
    const cardSummary = item.cardSummary ? `\nKnowledge Card: ${item.cardSummary}` : "";
    const excerptNotice = item.truncated ? "\nPartial section: use the node or anchor to read the complete source." : "";
    return `## ${index + 1}. ${item.path}${line}\nReason: ${item.reason}${entities}${sourceRefs}${riskNotes}${cardSummary}${excerptNotice}\n${heading}\n${item.content}`;
  });
  const hints = [
    context.mode ? `Mode: ${context.mode.name} (searchLimit ${context.mode.searchLimit}, maxDepth ${context.mode.maxDepth}; ${context.mode.reason})` : "",
    context.knownFiles?.length ? `Known files: ${context.knownFiles.join(", ")}` : "",
    context.suggestedNextQueries?.length ? `Suggested next queries:\n${context.suggestedNextQueries.map((query) => `- ${query}`).join("\n")}` : ""
  ].filter(Boolean);
  return [header, ...hints, ...items].join("\n\n");
}

function formatNode(node: NodeRecord, repository: GraphRepository, card?: KnowledgeCard, traversal?: NodeTraversal): string {
  const edges = repository.edgesForNode(node.id).slice(0, 12);
  const related = edges.map((edge) => {
    const otherId = edge.fromId === node.id ? edge.toId : edge.fromId;
    const other = repository.getNode(otherId);
    return `- ${edge.kind} ${edge.fromId === node.id ? "->" : "<-"} ${other?.label ?? otherId} (${edge.provenance}, confidence ${edge.confidence})`;
  });
  return [
    `${node.kind}: ${node.label}`,
    JSON.stringify(node.data, null, 2),
    related.length ? `Related edges:\n${related.join("\n")}` : "Related edges: none",
    card ? formatKnowledgeCard(card) : "",
    traversal ? formatNodeTraversal(traversal) : ""
  ].filter(Boolean).join("\n\n");
}

function formatTrace(trace: TraceResult): string {
  if (!trace.found) {
    return trace.message ?? "No MDGraph trace path found.";
  }
  if (!trace.steps.length) {
    return `Trace found: ${trace.from} is ${trace.to}`;
  }
  const steps = trace.steps.map((step, index) => (
    `${index + 1}. ${formatTraceStep(step)}`
  ));
  return [`Trace: ${trace.from} -> ${trace.to}`, ...steps].join("\n");
}

function formatTraceStep(step: TraceResult["steps"][number]): string {
  const edge = `${step.edgeKind} (${step.provenance}, confidence ${step.confidence})`;
  return step.traversalDirection === "forward"
    ? `${step.fromLabel} --${edge}--> ${step.toLabel}`
    : `${step.fromLabel} <--${edge}-- ${step.toLabel}`;
}

function resolveProjectRoot(rawProjectPath: unknown, fallback: string, boundProjectRoot: string): string {
  if (rawProjectPath === undefined || rawProjectPath === null || rawProjectPath === "") {
    return validatedBoundProjectRoot(path.resolve(fallback), boundProjectRoot);
  }
  if (typeof rawProjectPath !== "string") {
    throw new McpInputError("projectPath must be a string when provided");
  }
  return validatedBoundProjectRoot(path.resolve(rawProjectPath), boundProjectRoot);
}

function validatedProjectRoot(projectRoot: string): string {
  if (!fs.existsSync(projectRoot)) {
    throw new McpInputError(`Project root does not exist: ${projectRoot}`);
  }
  const stat = fs.statSync(projectRoot);
  if (!stat.isDirectory()) {
    throw new McpInputError(`Project root is not a directory: ${projectRoot}`);
  }
  return projectRoot;
}

function validatedBoundProjectRoot(projectRoot: string, boundProjectRoot: string): string {
  const resolved = validatedProjectRoot(projectRoot);
  try {
    assertProjectFilesInsideRoot(boundProjectRoot, resolved);
  } catch (error) {
    throw new McpInputError(error instanceof Error ? error.message : String(error));
  }
  if (!isPathInsideOrEqual(boundProjectRoot, fs.realpathSync(resolved))) {
    throw new McpInputError(`projectPath must stay inside served project root: ${boundProjectRoot}`);
  }
  return resolved;
}

function requiredString(value: unknown, field: string): string {
  if (typeof value !== "string" || !value.trim()) {
    throw new McpInputError(`Missing required string argument: ${field}`);
  }
  if (value.length > 10_000) {
    throw new McpInputError(`Argument too long: ${field}`);
  }
  return value.trim();
}

function readNodeTraversalOptions(args: Record<string, unknown>): ReturnType<typeof readTraversalOptions> {
  try {
    return readTraversalOptions(args);
  } catch (error) {
    if (error instanceof Error) {
      throw new McpInputError(error.message, { cause: error });
    }
    throw error;
  }
}

function optionalPositiveInteger(value: unknown, fallback: number): number {
  if (value === undefined || value === null) {
    return fallback;
  }
  const parsed = typeof value === "number" ? value : Number(value);
  if (!Number.isSafeInteger(parsed) || parsed <= 0) {
    throw new McpInputError(`Expected positive integer, got ${String(value)}`);
  }
  return parsed;
}

function optionalBoundedPositiveInteger(value: unknown, fallback: number, field: string, max: number): number {
  const parsed = optionalPositiveInteger(value, fallback);
  if (parsed > max) {
    throw new McpInputError(`${field} must be at most ${max}`);
  }
  return parsed;
}

function optionalStringArray(value: unknown, field: string): string[] {
  if (value === undefined || value === null) {
    return [];
  }
  if (!Array.isArray(value)) {
    throw new McpInputError(`${field} must be an array of strings when provided`);
  }
  if (value.length > 20) {
    throw new McpInputError(`${field} must include at most 20 entries`);
  }
  const result: string[] = [];
  for (const item of value) {
    if (typeof item !== "string") {
      throw new McpInputError(`${field} must contain only strings`);
    }
    const trimmed = item.trim();
    if (trimmed.length > 1_000) {
      throw new McpInputError(`${field} entry is too long`);
    }
    if (trimmed) {
      result.push(trimmed);
    }
  }
  return [...new Set(result)];
}

function optionalContextPackingStrategy(value: unknown): ContextPackingStrategy | undefined {
  if (value === undefined || value === null) {
    return undefined;
  }
  if (typeof value === "string" && CONTEXT_PACKING_STRATEGIES.includes(value as ContextPackingStrategy)) {
    return value as ContextPackingStrategy;
  }
  throw new McpInputError(`packingStrategy must be one of ${CONTEXT_PACKING_STRATEGIES.join(", ")}`);
}

function optionalPreferredDocumentType(value: unknown): DocumentKind | undefined {
  if (value === undefined || isDocumentKind(value)) {
    return value;
  }
  throw new McpInputError(`preferType must be one of ${DOCUMENT_KINDS.join(", ")}`);
}

function trimBlock(content: string, maxChars: number): string {
  if (content.length <= maxChars) {
    return content;
  }
  return `${content.slice(0, maxChars).trimEnd()}\n...`;
}

function unindexedMessage(projectRoot: string): string {
  return [
    "MDGraph index status: inactive",
    `Project: ${projectRoot}`,
    "No .mdgraph/graph.db index was found.",
    "Use normal file tools for this session, or run `mdgraph index` when the user asks to create/update the index."
  ].join("\n");
}
