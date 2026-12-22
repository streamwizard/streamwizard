import { stampAnchors, stampShownAnchors } from "@repo/cms";
import type { ContentDraft, DraftSection } from "@/lib/cms/draft";
import { anchorUpdates, type AnchorUpdate, type HeadingState } from "@/lib/cms/editor/heading-anchors";

// The #links of one page. A link is decided once and then stays, whatever the
// section or heading is renamed to and wherever it moves. Each editor looks
// after its own headings (heading-anchors.ts). This covers what they can't
// see: section titles, and the other editors on the page.

/**
 * The draft as the editor opens it, with the links the page has now written
 * down on every heading. A section that was saved without a title gets its link
 * from its first one, not from "Section 2".
 */
export function withPageLinks(draft: ContentDraft): ContentDraft {
  const { body, sections } = stampShownAnchors(draft.body, draft.sections);
  return {
    ...draft,
    body,
    sections: sections.map((section) => (section.title.trim() ? section : { ...section, anchor: null })),
  };
}

/** It has a title, and no link yet. */
export function needsLink(section: DraftSection): boolean {
  return section.anchor === null && section.title.trim() !== "";
}

/**
 * Gives sections with a title and no link theirs, the one a save would give
 * them. `typing` is the section whose title someone is in: "Inst" isn't it
 * yet. The same draft when there is nothing to do.
 */
export function keepSectionLinks(draft: ContentDraft, typing: string | null): ContentDraft {
  const waiting = (section: DraftSection) => needsLink(section) && section.id !== typing;
  if (!draft.sections.some(waiting)) return draft;
  const stamped = stampAnchors(draft.body, draft.sections).sections;
  return {
    ...draft,
    sections: draft.sections.map((section, index) =>
      waiting(section) ? { ...section, anchor: stamped[index]!.anchor } : section,
    ),
  };
}

export interface EditorHeadings {
  id: string;
  headings: HeadingState[];
}

/**
 * Keeps heading links unique across the editors on a page. Remembers which
 * editor a link was in: when a copy lands in another one, the original keeps
 * it, also when the copy comes first on the page. A heading that moved to
 * another editor takes its link along.
 */
export function createPageAnchors() {
  const owners = new Map<string, string>();

  /** What to change per editor, in the order given. `sectionAnchors` are never a heading's to take. */
  return (editors: readonly EditorHeadings[], sectionAnchors: readonly string[]): AnchorUpdate[][] => {
    const held = new Map(
      editors.map(({ id, headings }) => [id, new Set(headings.flatMap(({ anchor }) => anchor ?? []))]),
    );
    for (const [anchor, id] of owners) if (!held.get(id)?.has(anchor)) owners.delete(anchor);
    for (const [id, anchors] of held) for (const anchor of anchors) if (!owners.has(anchor)) owners.set(anchor, id);

    return editors.map(({ id, headings }) => {
      const elsewhere = [...owners].flatMap(([anchor, owner]) => (owner === id ? [] : [anchor]));
      const updates = anchorUpdates(headings, new Set([...sectionAnchors, ...elsewhere]));
      for (const { anchor } of updates) if (anchor) owners.set(anchor, id);
      return updates;
    });
  };
}
