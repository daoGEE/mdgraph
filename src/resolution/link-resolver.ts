import path from "node:path";
import type { ParsedDocument } from "../types.js";
import { normalizePath, slugifyHeading } from "../utils/text.js";

export interface ResolvedReference {
  nodeId: string;
  documentId: string;
  sectionId?: string;
}

export type ReferenceResolution =
  | { status: "resolved"; reference: ResolvedReference }
  | { status: "ambiguous"; paths: string[] }
  | { status: "missing" };

export type LinkDocument = Pick<ParsedDocument, "id" | "relativePath" | "title" | "frontmatter" | "sections">;

export class LinkResolver {
  private readonly documentsByPath = new Map<string, LinkDocument>();
  private readonly documentsByDeclaredId = new Map<string, string[]>();
  private readonly documentAliases = new Map<string, LinkDocument>();
  private readonly ambiguousAliases = new Map<string, string[]>();
  private readonly sectionsByDocumentAndAnchor = new Map<string, string>();

  constructor(documents: readonly LinkDocument[]) {
    const aliases = new Map<string, LinkDocument[]>();

    for (const document of documents) {
      this.documentsByPath.set(normalizeExactPath(document.relativePath), document);
      if (document.frontmatter.id) {
        const key = document.frontmatter.id.toLowerCase();
        const paths = this.documentsByDeclaredId.get(key) ?? [];
        paths.push(document.relativePath);
        this.documentsByDeclaredId.set(key, paths);
      }
      for (const alias of new Set(documentAliases(document))) {
        const candidates = aliases.get(alias) ?? [];
        candidates.push(document);
        aliases.set(alias, candidates);
      }
      for (const section of document.sections) {
        this.addSectionAnchor(document.id, section.anchor, section.id, true);
        this.addSectionAnchor(document.id, slugifyHeading(section.heading), section.id, false);
      }
    }

    for (const [alias, candidates] of aliases) {
      const uniqueCandidates = [...new Map(candidates.map((document) => [document.relativePath, document])).values()];
      if (uniqueCandidates.length === 1) {
        this.documentAliases.set(alias, uniqueCandidates[0]);
      } else {
        this.ambiguousAliases.set(alias, uniqueCandidates.map((document) => document.relativePath).sort());
      }
    }
  }

  resolveDocumentRef(reference: string, fromDocument?: ParsedDocument, anchor?: string): ResolvedReference | undefined {
    const result = this.resolveDocumentRefDetails(reference, fromDocument, anchor);
    return result.status === "resolved" ? result.reference : undefined;
  }

  resolveDocumentRefDetails(reference: string, fromDocument?: ParsedDocument, anchor?: string): ReferenceResolution {
    const parsedReference = splitReferenceAnchor(reference, anchor);
    const portableReference = normalizePath(parsedReference.reference).trim();
    const normalizedReference = normalizeReference(portableReference);
    if (!normalizedReference && !(fromDocument && parsedReference.anchor)) {
      return { status: "missing" };
    }

    const relativeReference = fromDocument && normalizedReference && isRelativeMarkdownPath(portableReference)
      ? path.posix.normalize(path.posix.join(path.posix.dirname(fromDocument.relativePath), portableReference))
      : portableReference;
    const exactDocument = stripMarkdownExtension(portableReference) !== portableReference
      ? this.documentsByPath.get(normalizeExactPath(relativeReference)) ?? this.documentsByPath.get(normalizeExactPath(portableReference))
      : undefined;
    const declaredPaths = this.documentsByDeclaredId.get(parsedReference.reference.trim().toLowerCase());
    if (!exactDocument && declaredPaths && declaredPaths.length > 1) {
      return { status: "ambiguous", paths: [...declaredPaths].sort() };
    }
    const joinedReference = normalizeReference(relativeReference);
    const alias = this.documentAliases.has(joinedReference) || this.ambiguousAliases.has(joinedReference)
      ? joinedReference
      : stripMarkdownExtension(joinedReference);

    const document = exactDocument ?? (joinedReference
      ? this.documentAliases.get(alias)
      : fromDocument);
    if (!document) {
      const paths = this.ambiguousAliases.get(alias);
      return paths ? { status: "ambiguous", paths: [...paths] } : { status: "missing" };
    }

    const sectionId = parsedReference.anchor ? this.resolveSectionAnchor(document.id, parsedReference.anchor) : undefined;
    if (parsedReference.anchor && !sectionId) {
      return { status: "missing" };
    }
    return { status: "resolved", reference: { nodeId: sectionId ?? document.id, documentId: document.id, sectionId } };
  }

  resolveMarkdownUrl(url: string, fromDocument: ParsedDocument): ResolvedReference | undefined {
    const result = this.resolveMarkdownUrlDetails(url, fromDocument);
    return result.status === "resolved" ? result.reference : undefined;
  }

  resolveMarkdownUrlDetails(url: string, fromDocument: ParsedDocument): ReferenceResolution {
    const target = parseLocalMarkdownUrl(url);
    if (!target) return { status: "missing" };
    let result: ReferenceResolution = target.pathname
      ? this.resolveDocumentRefDetails(target.pathname, fromDocument, "")
      : { status: "resolved", reference: { nodeId: fromDocument.id, documentId: fromDocument.id } };
    if (result.status === "missing" && target.pathname !== target.rawPathname) {
      result = this.resolveDocumentRefDetails(target.rawPathname, fromDocument, "");
    }
    if (result.status !== "resolved" || !target.fragment) return result;

    const { documentId } = result.reference;
    const sectionId = this.resolveSectionAnchor(documentId, target.fragment)
      ?? this.resolveSectionAnchor(documentId, target.rawFragment ?? "");
    return sectionId
      ? { status: "resolved", reference: { nodeId: sectionId, documentId, sectionId } }
      : { status: "missing" };
  }

  private addSectionAnchor(documentId: string, anchor: string, sectionId: string, canonical: boolean): void {
    const key = `${documentId}:${anchor}`;
    if (canonical || !this.sectionsByDocumentAndAnchor.has(key)) {
      this.sectionsByDocumentAndAnchor.set(key, sectionId);
    }
  }

  private resolveSectionAnchor(documentId: string, anchor: string): string | undefined {
    return this.sectionsByDocumentAndAnchor.get(`${documentId}:${slugifyHeading(anchor)}`);
  }

}

export function parseLocalMarkdownUrl(url: string) {
  if (!url || /^(?:[a-z][a-z0-9+.-]*:|\/\/)/i.test(url)) return undefined;

  const fragmentIndex = url.indexOf("#");
  const beforeFragment = fragmentIndex < 0 ? url : url.slice(0, fragmentIndex);
  const rawPathname = beforeFragment.split("?", 1)[0];
  const rawFragment = fragmentIndex < 0 ? undefined : url.slice(fragmentIndex + 1);
  return {
    pathname: decodeUrlPart(rawPathname),
    fragment: rawFragment === undefined ? undefined : decodeUrlPart(rawFragment),
    rawPathname,
    rawFragment
  };
}

function decodeUrlPart(value: string): string {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

function documentAliases(document: LinkDocument): string[] {
  const withoutExtension = stripMarkdownExtension(document.relativePath);
  const basename = path.posix.basename(withoutExtension);
  return [
    document.relativePath,
    withoutExtension,
    basename,
    document.frontmatter.id,
    document.title
  ]
    .filter((value): value is string => Boolean(value))
    .map(normalizeReference);
}

function normalizeReference(value: string): string {
  return stripMarkdownExtension(normalizeDocumentPath(value));
}

function normalizeDocumentPath(value: string): string {
  return normalizeExactPath(value).toLowerCase();
}

function normalizeExactPath(value: string): string {
  return normalizePath(value).trim().replace(/^\.\//, "");
}

function splitReferenceAnchor(reference: string, anchor?: string): { reference: string; anchor?: string } {
  if (anchor !== undefined) {
    return { reference, anchor };
  }
  const hashIndex = reference.indexOf("#");
  if (hashIndex < 0) {
    return { reference };
  }
  return {
    reference: reference.slice(0, hashIndex),
    anchor: reference.slice(hashIndex + 1) || undefined
  };
}

function stripMarkdownExtension(value: string): string {
  return value.replace(/\.(?:md|mdx)$/i, "");
}

function isRelativeMarkdownPath(value: string): boolean {
  return /^\.?\.?\//.test(value) || /\.(?:md|mdx)(?:#|$)/i.test(value);
}
