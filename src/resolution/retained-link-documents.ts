import type { GraphRepository } from "../db/repositories.js";
import type { ParsedSection } from "../types.js";
import type { LinkDocument } from "./link-resolver.js";

export function readRetainedLinkDocuments(repository: GraphRepository, skippedPaths: ReadonlySet<string>): LinkDocument[] {
  if (!skippedPaths.size) return [];
  const documents = repository.allDocuments().filter((document) => skippedPaths.has(document.path));
  if (!documents.length) return [];
  const sectionsByDocumentId = new Map<string, ParsedSection[]>(documents.map((document) => [document.id, []]));
  for (const section of repository.allSections()) sectionsByDocumentId.get(section.documentId)?.push(section);
  return documents.map((document) => ({
    id: document.id,
    relativePath: document.path,
    title: document.title,
    frontmatter: { id: typeof document.metadata?.frontmatterId === "string" ? document.metadata.frontmatterId : undefined },
    sections: sectionsByDocumentId.get(document.id)!
  }));
}
