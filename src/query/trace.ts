import { formatAmbiguousNodeQuery } from "./node-resolution.js";
import type { GraphEdge, TraceStep } from "../types.js";
import { GraphRepository } from "../db/repositories.js";

export interface TraceResult {
  from: string;
  to: string;
  found: boolean;
  steps: TraceStep[];
  message?: string;
}

export function traceNodes(repository: GraphRepository, fromQuery: string, toQuery: string, maxDepth = 6): TraceResult {
  const start = repository.resolveNodeDetailed(fromQuery);
  const end = repository.resolveNodeDetailed(toQuery);
  if (start.status !== "found" || end.status !== "found") {
    const unresolved = start.status !== "found" ? start : end;
    const message = unresolved.status === "ambiguous"
      ? formatAmbiguousNodeQuery(unresolved)
      : start.status !== "found" ? `Start node not found: ${fromQuery}` : `End node not found: ${toQuery}`;
    return { from: fromQuery, to: toQuery, found: false, steps: [], message };
  }
  const from = start.node;
  const to = end.node;
  if (from.id === to.id) return { from: from.label, to: to.label, found: true, steps: [] };

  const incoming = new Map<string, GraphEdge>();
  let frontier = [from.id];
  for (let depth = 0; frontier.length && depth < maxDepth; depth++) {
    const next: string[] = [];
    for (const nodeId of frontier) {
      for (const edge of repository.edgesForNode(nodeId)) {
        const neighbor = edge.fromId === nodeId ? edge.toId : edge.fromId;
        if (neighbor === from.id || incoming.has(neighbor)) continue;
        incoming.set(neighbor, edge);
        if (neighbor === to.id) {
          const path: GraphEdge[] = [];
          let cursor = to.id;
          while (cursor !== from.id) {
            const step = incoming.get(cursor)!;
            path.push(step);
            cursor = step.fromId === cursor ? step.toId : step.fromId;
          }
          return { from: from.label, to: to.label, found: true, steps: toTraceSteps(repository, from.id, path.reverse()) };
        }
        next.push(neighbor);
      }
    }
    frontier = next;
  }

  return { from: from.label, to: to.label, found: false, steps: [], message: "No path found within the trace depth budget." };
}

function toTraceSteps(repository: GraphRepository, startId: string, path: GraphEdge[]): TraceStep[] {
  const steps: TraceStep[] = [];
  let currentId = startId;
  for (const edge of path) {
    const nextId = edge.fromId === currentId ? edge.toId : edge.fromId;
    const traversalDirection = edge.fromId === currentId ? "forward" : "reverse";
    steps.push({
      fromId: currentId,
      fromLabel: repository.getNode(currentId)?.label ?? currentId,
      edgeFromId: edge.fromId,
      edgeToId: edge.toId,
      edgeKind: edge.kind,
      toId: nextId,
      toLabel: repository.getNode(nextId)?.label ?? nextId,
      traversalDirection,
      confidence: edge.confidence,
      provenance: edge.provenance
    });
    currentId = nextId;
  }
  return steps;
}
