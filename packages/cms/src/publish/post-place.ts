import { START_LENGTH, type PostPlace } from "@repo/schemas/cms-preview-messages";
import { CHALLENGE_BLOCKS } from "../challenge-blocks";
import { inlineText, walk, type Doc, type DocNode } from "../doc";

// The places in a post that a click in the preview or the cursor in the editor
// can be in: every block without other blocks in it. A list or a table isn't
// one, the paragraphs in it are. find-place.ts finds them again.

/** What a text starts with, on one line. */
export const startOf = (text: string) => text.replace(/\s+/g, " ").trim().slice(0, START_LENGTH);

/** What each kind of block is known by, besides where it is. */
const KNOWN_BY: Record<string, (node: DocNode) => string> = {
  paragraph: inlineText,
  heading: inlineText,
  codeBlock: inlineText,
  image: ({ attrs }) => String(attrs?.assetId ?? ""),
  embed: ({ attrs }) => `${attrs?.provider} ${attrs?.id}`,
  horizontalRule: () => "",
  // What is in these isn't text, and a post rarely has two of a kind.
  ...Object.fromEntries(Object.values(CHALLENGE_BLOCKS).map((type) => [type, () => type])),
};

/** The place of a block. Null for one that only holds other blocks. */
export function blockPlace(node: DocNode, path: number[], section?: number): PostPlace | null {
  const known = Object.hasOwn(KNOWN_BY, node.type) ? KNOWN_BY[node.type] : undefined;
  if (!known) return null;
  return { kind: "block", ...(section !== undefined && { section }), path, node: node.type, start: startOf(known(node)) };
}

/** Every place in a text, in reading order. */
export function placesIn(doc: Doc, section?: number): PostPlace[] {
  const places: PostPlace[] = [];
  walk(doc, (node, path) => {
    const place = blockPlace(node, path, section);
    if (place) places.push(place);
  });
  return places;
}
