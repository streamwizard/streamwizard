import { inlineText, walk, type Doc, type DocNode } from "./doc";
import { isValidSlug, slugify } from "./slug";

export interface TocEntry {
  level: number;
  text: string;
  anchor: string;
}

// Hands out anchors that are unique within one page: "setup", "setup-2", ...
// A guide shares one across its body and every section, since they all end
// up on the same page.
export class AnchorRegistry {
  private readonly taken = new Set<string>();

  /** Takes a stored anchor off the market. Null when it isn't usable or something else has it. */
  reserve(anchor: string | null | undefined): string | null {
    if (!anchor || !isValidSlug(anchor) || this.taken.has(anchor)) return null;
    this.taken.add(anchor);
    return anchor;
  }

  /**
   * `preferred` is the anchor the heading already carries. It wins when it is
   * a usable slug and nothing else on the page took it, so rewording a
   * heading doesn't move it.
   */
  claim(text: string, preferred?: string | null): string {
    const own = this.reserve(preferred);
    if (own) return own;
    const base = slugify(text, 60) || "section";
    let anchor = base;
    for (let n = 2; this.taken.has(anchor); n++) anchor = `${base}-${n}`;
    this.taken.add(anchor);
    return anchor;
  }
}

function storedAnchor(heading: DocNode): string | null {
  return typeof heading.attrs?.anchor === "string" ? heading.attrs.anchor : null;
}

// Every heading in document order with the anchor it gets on the page. The
// renderer calls this too and assigns anchors by position, so the table of
// contents and the heading ids can never disagree.
export function extractToc(doc: Doc, anchors: AnchorRegistry = new AnchorRegistry()): TocEntry[] {
  const entries: TocEntry[] = [];
  walk(doc, (node) => {
    if (node.type !== "heading") return;
    const text = inlineText(node).trim();
    const level = typeof node.attrs?.level === "number" ? node.attrs.level : 2;
    entries.push({ level, text, anchor: anchors.claim(text, storedAnchor(node)) });
  });
  return entries;
}

interface OutlinedSection {
  title: string;
  body: Doc;
  anchor?: string | null;
}

export interface PageOutline {
  /** Every heading on the page, in order: the table of contents. */
  toc: TocEntry[];
  /** Anchors of the body's headings, in document order. */
  bodyAnchors: string[];
  /** Per guide section: its own anchor (an H2 on the page), then its headings'. */
  sections: { anchor: string; headingAnchors: string[] }[];
}

/**
 * The one place anchors are handed out for a whole page. The editor stores
 * what this returns, and the renderer calls it again on the same content, so
 * heading ids and table-of-contents links always agree.
 */
export function pageOutline(
  body: Doc,
  sections: readonly OutlinedSection[] = [],
): PageOutline {
  const anchors = new AnchorRegistry();
  const bodyToc = extractToc(body, anchors);
  const toc = [...bodyToc];
  const outline = sections.map((section, index) => {
    const title = section.title.trim();
    const anchor = anchors.claim(sectionWords(section, index), section.anchor ?? null);
    const headings = extractToc(section.body, anchors);
    toc.push({ level: 2, text: title, anchor }, ...headings);
    return { anchor, headingAnchors: headings.map((entry) => entry.anchor) };
  });
  return { toc, bodyAnchors: bodyToc.map((entry) => entry.anchor), sections: outline };
}

/** What a section's anchor is made of. */
function sectionWords(section: OutlinedSection, index: number): string {
  return section.title.trim() || `section ${index + 1}`;
}

/** The doc with `next` as the anchor of each heading, in order. A heading without words has none. */
function withAnchors(doc: Doc, next: (heading: DocNode, index: number) => string): Doc {
  let index = 0;
  const map = (nodes: DocNode[]): DocNode[] =>
    nodes.map((node) => {
      if (node.type === "heading") {
        const anchor = next(node, index++);
        return inlineText(node).trim() ? { ...node, attrs: { ...node.attrs, anchor } } : node;
      }
      return node.content ? { ...node, content: map(node.content) } : node;
    });
  return { ...doc, content: map(doc.content) };
}

/**
 * Writes the anchor of every section and heading down, so none of them depends
 * on what else is on the page any more. An anchor something already has stays
 * where it is: sections first, then headings in page order. Whatever is new, or
 * a copy, gets one that is still free.
 */
export function stampAnchors<S extends OutlinedSection>(
  body: Doc,
  sections: readonly S[] = [],
): { body: Doc; sections: (S & { anchor: string })[] } {
  const anchors = new AnchorRegistry();
  const keptBySections = sections.map((section) => anchors.reserve(section.anchor));
  const kept = [body, ...sections.map((section) => section.body)].map((doc) => {
    const own: (string | null)[] = [];
    walk(doc, (node) => {
      if (node.type === "heading") own.push(anchors.reserve(storedAnchor(node)));
    });
    return own;
  });
  const stamp = (doc: Doc, own: (string | null)[]) =>
    withAnchors(doc, (heading, index) => own[index] ?? anchors.claim(inlineText(heading).trim()));
  const stampedBody = stamp(body, kept[0]!);
  return {
    body: stampedBody,
    sections: sections.map((section, index) => ({
      ...section,
      anchor: keptBySections[index] ?? anchors.claim(sectionWords(section, index)),
      body: stamp(section.body, kept[index + 1]!),
    })),
  };
}

/**
 * Writes down the anchors the page shows now. For content from before they
 * were stored: from here on they stay, whatever is added above them.
 */
export function stampShownAnchors<S extends OutlinedSection>(
  body: Doc,
  sections: readonly S[] = [],
): { body: Doc; sections: S[] } {
  const outline = pageOutline(body, sections);
  return {
    body: withAnchors(body, (_, index) => outline.bodyAnchors[index]!),
    sections: sections.map((section, at) => ({
      ...section,
      body: withAnchors(section.body, (_, index) => outline.sections[at]!.headingAnchors[index]!),
    })),
  };
}
