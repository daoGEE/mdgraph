import type { GraphRepository, NodeRecord } from "../db/repositories.js";
import type { TraceStep } from "../types.js";

export const TRAVERSAL_DIRECTIONS = ["in", "out"] as const;
type TraversalDirection = typeof TRAVERSAL_DIRECTIONS[number];

export interface TraversalOptions {
  direction: TraversalDirection;
  depth: number;
  limit: number;
}

type TraversalStep = TraceStep & {
  edgeId: string;
  viaDocument?: { id: string; path: string };
};
interface TraversalPath {
  steps: TraversalStep[];
}

export interface NodeTraversal extends TraversalOptions {
  paths: TraversalPath[];
  truncated: boolean;
}

export function readTraversalOptions(args: { direction?: unknown; depth?: unknown; limit?: unknown }): TraversalOptions | undefined {
  if (args.direction === undefined && args.depth === undefined && args.limit === undefined) return undefined;
  const direction = args.direction === undefined ? "in" : args.direction;
  if (direction !== "in" && direction !== "out") {
    throw new Error("direction must be in or out");
  }
  return {
    direction,
    depth: positiveInteger(args.depth, "depth", 1),
    limit: positiveInteger(args.limit, "limit", 50)
  };
}

function positiveInteger(value: unknown, name: string, fallback: number): number {
  if (value === undefined) return fallback;
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 1) {
    throw new Error(`${name} must be a positive safe integer`);
  }
  return value;
}

interface Endpoint {
  label: string;
  scopeId: string;
}

// Keep section anchors in the evidence while expanding the owning document on the next hop.
function readEndpoint(repository: GraphRepository, node: NodeRecord): Endpoint {
  const data = node.data;
  if (node.kind === "section" && "anchor" in data) {
    const owner = repository.getNode(data.documentId);
    const path = owner && "path" in owner.data ? owner.data.path : data.documentId;
    return { label: `${path}#${data.anchor}`, scopeId: data.documentId };
  }
  return { label: "path" in data ? data.path : node.label, scopeId: node.id };
}

export function traverseNode(repository: GraphRepository, start: NodeRecord, options: TraversalOptions): NodeTraversal {
  const result: NodeTraversal = { ...options, paths: [], truncated: false };
  const endpoints = new Map([[start.id, readEndpoint(repository, start)]]);
  function endpoint(id: string): Endpoint {
    let value = endpoints.get(id);
    if (!value) {
      const node = repository.getNode(id);
      value = node ? readEndpoint(repository, node) : { label: id, scopeId: id };
      endpoints.set(id, value);
    }
    return value;
  }

  const startScope = endpoint(start.id).scopeId;
  const scheduled = new Set([start.id]);
  const emittedEdges = new Set<string>();
  const queue: Array<{ id: string; steps: TraversalStep[]; ancestors: string[] }> = [
    { id: start.id, steps: [], ancestors: [startScope] }
  ];
  const incoming = options.direction === "in";
  for (let index = 0; index < queue.length; index++) {
    const current = queue[index];
    const scope = endpoint(current.id);
    const scopeId = scope.scopeId;
    const arrivalId = current.steps.at(-1)?.toId;
    for (const edge of repository.traversalEdges(current.id, options.direction)) {
      const fromId = incoming ? edge.toId : edge.fromId;
      const toId = incoming ? edge.fromId : edge.toId;
      if (fromId === toId || toId === start.id || emittedEdges.has(edge.id)) continue;
      const next = endpoint(toId);
      if (next.scopeId === scopeId) {
        if (current.steps.some((step) => step.fromId === toId || step.toId === toId)) continue;
      } else if (current.ancestors.includes(next.scopeId)) {
        continue;
      }
      if (result.paths.length === options.limit) {
        result.truncated = true;
        return result;
      }
      const step: TraversalStep = {
        edgeId: edge.id, edgeKind: edge.kind, provenance: edge.provenance, confidence: edge.confidence,
        edgeFromId: edge.fromId, edgeToId: edge.toId,
        fromId, fromLabel: endpoint(fromId).label, toId, toLabel: next.label,
        traversalDirection: incoming ? "reverse" : "forward"
      };
      if (fromId !== (arrivalId ?? start.id)) {
        step.viaDocument = { id: scopeId, path: scope.label };
      }
      const steps = [...current.steps, step];
      result.paths.push({ steps });
      emittedEdges.add(edge.id);
      if (steps.length < options.depth && !scheduled.has(next.scopeId)) {
        scheduled.add(next.scopeId);
        const ancestors = next.scopeId === scopeId ? current.ancestors : [...current.ancestors, next.scopeId];
        queue.push({ id: next.scopeId, steps, ancestors });
      }
    }
  }
  return result;
}

export function formatNodeTraversal(traversal: NodeTraversal): string {
  const lines = [`Traversal (${traversal.direction}, depth ${traversal.depth}):`];
  for (const { steps } of traversal.paths) {
    lines.push(`- ${steps.length} hop(s)`);
    for (const step of steps) {
      if (step.viaDocument) lines.push(`  via document ${step.viaDocument.path}`);
      const edge = `${step.edgeKind}/${step.provenance}, confidence ${step.confidence}`;
      lines.push(step.traversalDirection === "reverse"
        ? `  ${step.fromLabel} <--[${edge}]-- ${step.toLabel}`
        : `  ${step.fromLabel} --[${edge}]--> ${step.toLabel}`);
    }
  }
  if (!traversal.paths.length) lines.push("No matching relationships.");
  if (traversal.truncated) lines.push(`Showing ${traversal.limit} paths. Increase limit to see more.`);
  return lines.join("\n");
}
