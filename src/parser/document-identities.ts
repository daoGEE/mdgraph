import type { ParsedDocument } from "../types.js";
import { stableId } from "../utils/id.js";

type DocumentIdentityInput = Pick<ParsedDocument, "relativePath" | "frontmatter">;

export function preferredDocumentId(document: DocumentIdentityInput): string {
  return stableId("document", document.frontmatter.id ?? document.relativePath.toLowerCase());
}

export function resolveDocumentIdentities(
  documents: readonly ParsedDocument[],
  retained: readonly DocumentIdentityInput[] = []
): { documents: ParsedDocument[]; collisions: Array<{ declaredId?: string; paths: string[] }> } {
  const groups = new Map<string, DocumentIdentityInput[]>();
  for (const document of [...documents, ...retained]) {
    const id = preferredDocumentId(document);
    const group = groups.get(id) ?? [];
    group.push(document);
    groups.set(id, group);
  }

  const collisions = [...groups.values()]
    .filter((group) => group.length > 1)
    .map((group) => ({
      declaredId: group.find((document) => document.frontmatter.id !== undefined)?.frontmatter.id,
      paths: group.map((document) => document.relativePath).sort()
    }));

  return {
    documents: documents.map((document) => {
      const preferred = preferredDocumentId(document);
      const id = groups.get(preferred)!.length > 1 ? `document:${stableId("path", document.relativePath)}` : preferred;
      return rekeyDocument(document, id);
    }),
    collisions
  };
}

function rekeyDocument(document: ParsedDocument, id: string): ParsedDocument {
  if (document.id === id) return document;

  const sectionIds = new Map<string, string>();
  const sections = document.sections.map((section) => {
    const sectionId = stableId("section", `${id}:${section.anchor || "root"}`);
    sectionIds.set(section.id, sectionId);
    return { ...section, id: sectionId };
  });
  function rekeyReference<T extends { sectionId?: string }>(reference: T): T {
    return reference.sectionId ? { ...reference, sectionId: sectionIds.get(reference.sectionId) } : reference;
  }

  return {
    ...document,
    id,
    sections,
    markdownLinks: document.markdownLinks.map(rekeyReference),
    wikiLinks: document.wikiLinks.map(rekeyReference),
    codeBlocks: document.codeBlocks.map(rekeyReference),
    inlineCode: document.inlineCode.map(rekeyReference)
  };
}
