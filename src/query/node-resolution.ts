import type { NodeResolution } from "../db/repositories.js";

export function formatAmbiguousNodeQuery(resolution: Extract<NodeResolution, { status: "ambiguous" }>): string {
  if (resolution.error === "ambiguous_document") {
    const paths = resolution.candidates.map((candidate) => `- ${candidate.documentPath}`).join("\n");
    return `Ambiguous document query: ${resolution.query}\nUse an exact document path or graph ID.\n${paths}`;
  }
  const candidates = resolution.candidates.map((candidate) =>
    `- ${candidate.documentPath}#${candidate.anchor}:${candidate.line} (${candidate.heading})`
  ).join("\n");
  return `Ambiguous section query: ${resolution.query}\n${candidates}`;
}
