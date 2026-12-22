import { isValidSlug, slugify } from "@repo/cms";

// When a heading gets its anchor, and when it loses it.
//
// An anchor is a URL: #set-up-obs is what someone linked to, and rewording
// the heading must not move it. So it is decided once, from the text the
// heading first had, and then left alone. Pure, so the rules can be read and
// tested without an editor.

export interface HeadingState {
  /** Where the heading starts in the document, for the transaction. */
  pos: number;
  text: string;
  anchor: string | null;
  /** The caret is inside this heading: it is still being typed. */
  holdsSelection: boolean;
}

export interface AnchorUpdate {
  pos: number;
  /** null clears the anchor, so an emptied heading can earn a new one. */
  anchor: string | null;
}

/** Headings are one page section each; 60 characters is plenty for a fragment. */
const MAX_ANCHOR_LENGTH = 60;

/**
 * What to change about the headings in one editor. A heading keeps its anchor
 * whatever it is reworded to; the moves are stamping one that has none,
 * clearing one that has lost its text, and giving a copy its own. Splitting,
 * duplicating or pasting a heading copies the anchor with it: the first on the
 * page keeps the link, so readers land where they always did.
 *
 * `elsewhere`: anchors that belong to other parts of the page. A guide's intro
 * and each section are separate editors, see createPageAnchors.
 */
export function anchorUpdates(
  headings: readonly HeadingState[],
  elsewhere: ReadonlySet<string> = new Set(),
): AnchorUpdate[] {
  const updates: AnchorUpdate[] = [];
  const taken = new Set([...elsewhere, ...headings.flatMap((heading) => (heading.anchor ? [heading.anchor] : []))]);
  const kept = new Set(elsewhere);

  for (const heading of headings) {
    const text = heading.text.trim();

    if (!text) {
      // Emptied: drop the anchor so retyping earns one from the new words,
      // rather than keeping a slug of something nobody can see.
      if (heading.anchor) updates.push({ pos: heading.pos, anchor: null });
      continue;
    }

    if (heading.anchor && !kept.has(heading.anchor)) {
      kept.add(heading.anchor);
      continue;
    }

    const base = slugify(text, MAX_ANCHOR_LENGTH);
    // Stamping mid-word would freeze "Setup" as "s" on the first keystroke.
    if (heading.holdsSelection || !isValidSlug(base)) {
      if (heading.anchor) updates.push({ pos: heading.pos, anchor: null });
      continue;
    }

    let anchor = base;
    for (let n = 2; taken.has(anchor); n++) anchor = `${base}-${n}`;
    taken.add(anchor);
    updates.push({ pos: heading.pos, anchor });
  }

  return updates;
}
