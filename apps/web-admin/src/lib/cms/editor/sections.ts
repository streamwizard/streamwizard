import { AnchorRegistry, inlineText, walk } from "@repo/cms";
import { emptyDoc, type DraftSection } from "@/lib/cms/draft";

// Adding, copying and bringing back guide sections. Pure: the menu on each
// section and the toast after a delete call these.

export function newSection(): DraftSection {
  return { id: crypto.randomUUID(), title: "", anchor: null, body: emptyDoc() };
}

/** `section` before the one at `index`, or at the end when there is none. */
export function insertSection(sections: DraftSection[], index: number, section: DraftSection): DraftSection[] {
  return [...sections.slice(0, index), section, ...sections.slice(index)];
}

/** One section, one place up (-1) or down (1). At either end nothing moves. */
export function moveSection(sections: DraftSection[], id: string, by: -1 | 1): DraftSection[] {
  const from = sections.findIndex((section) => section.id === id);
  const other = sections[from + by];
  if (from < 0 || !other) return sections;
  const next = [...sections];
  next[from + by] = sections[from]!;
  next[from] = other;
  return next;
}

/**
 * A second one with the same title and text. Its headings get links of their
 * own: with the same ones, the copy would take over the original's as soon as
 * it is moved above it. `taken` is every link on the page. Its own link comes
 * from its title on the first save, like any new section's.
 */
export function copyOfSection(section: DraftSection, taken: readonly string[]): DraftSection {
  const anchors = new AnchorRegistry();
  for (const anchor of taken) anchors.claim(anchor, anchor);
  anchors.claim(section.title);
  const body = structuredClone(section.body);
  walk(body, (node) => {
    if (node.type === "heading" && node.attrs?.anchor)
      node.attrs = { ...node.attrs, anchor: anchors.claim(inlineText(node).trim()) };
  });
  return { ...newSection(), title: section.title, body };
}

export interface RemovedSection {
  section: DraftSection;
  /** Ids of the sections in order, with this one and the ones deleted before it in their places. */
  order: string[];
}

/** What to remember of the section at `index` when it is deleted. `gone`: the ones deleted earlier. */
export function removedSection(
  sections: DraftSection[],
  index: number,
  gone: readonly RemovedSection[],
): RemovedSection {
  return { section: sections[index]!, order: gone.reduce(putBack, sections).map((section) => section.id) };
}

/**
 * Puts a deleted section back after the ones that came before it. It is the
 * same section with the same id and link, so it makes no difference whether the
 * post was saved without it in the meantime.
 */
export function putBack(sections: DraftSection[], { section, order }: RemovedSection): DraftSection[] {
  if (sections.some((other) => other.id === section.id)) return sections;
  const before = new Set(order.slice(0, order.indexOf(section.id)));
  const index = sections.map((other) => before.has(other.id)).lastIndexOf(true) + 1;
  return insertSection(sections, index, section);
}
