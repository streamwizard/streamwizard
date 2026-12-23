import type { PostPlace } from "@repo/schemas/cms-preview-messages";

// The preview shows the last save and the editor what was typed since, so a
// place from one can have moved or changed in the other. Pure, and rather
// nothing than the wrong block.

/** How much of the words have to be the same to still call it the same text. */
export const ALIKE = 0.7;

/** The same spot, whatever it says there. */
export function samePosition(a: PostPlace, b: PostPlace): boolean {
  if (a.kind === "field" || b.kind === "field") return a.kind === "field" && b.kind === "field" && a.field === b.field;
  if (a.kind !== b.kind || a.section !== b.section) return false;
  return a.kind === "section" || (b.kind === "block" && a.path.join() === b.path.join());
}

function sameContent(a: PostPlace, b: PostPlace): boolean {
  if (a.kind === "field" || b.kind === "field") return true;
  if (a.kind !== b.kind || a.start !== b.start) return false;
  // Without text there is only the type to go by. With it, a paragraph can have become a heading.
  return a.start !== "" || a.kind === "section" || (b.kind === "block" && a.node === b.node);
}

export const wordsOf = (text: string): string[] => text.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];

/** How many of their words two texts share, in any order: from 0 to 1, which is all of them. 0 without words. */
export function sharedWords(a: string, b: string): number {
  const left = wordsOf(a);
  const words = wordsOf(b);
  const longest = Math.max(left.length, words.length);
  const shared = words.filter((word) => {
    const at = left.indexOf(word);
    if (at !== -1) left.splice(at, 1);
    return at !== -1;
  });
  return longest === 0 ? 0 : shared.length / longest;
}

/** Whether someone edited one into the other, by the words they share. */
function alike(a: PostPlace, b: PostPlace): boolean {
  if (a.kind === "field" || b.kind === "field" || a.kind !== b.kind) return false;
  if (a.kind === "block" && b.kind === "block" && a.node !== b.node) return false;
  return sharedWords(a.start, b.start) >= ALIKE;
}

/**
 * Which of these is the place that is asked for, like findIndex. It is where it
 * was, or the only other one with the same start, or edited but still there. -1
 * when it is gone, or when nobody can tell which one it is.
 */
export function findPlace(places: readonly PostPlace[], wanted: PostPlace): number {
  const at = places.findIndex((place) => samePosition(place, wanted));
  const there = places[at];
  if (there && sameContent(there, wanted)) return at;
  if (wanted.kind !== "field" && wanted.start !== "") {
    const moved = places.flatMap((place, index) => (place.kind === wanted.kind && sameContent(place, wanted) ? [index] : []));
    if (moved.length > 0) return moved.length === 1 ? moved[0]! : -1;
  }
  return there && alike(there, wanted) ? at : -1;
}
