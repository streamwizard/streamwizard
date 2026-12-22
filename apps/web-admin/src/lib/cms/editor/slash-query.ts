import type { Node } from "@tiptap/pm/model";
import { groupBlocks, matchBlocks, type BlockOption, type BlockSection } from "@/lib/cms/editor/blocks";

// What the slash menu shows for the text typed after the "/".

/**
 * The blocks for `query`: in groups before anything is typed, after that one
 * list with the best match on top, because that is what Enter picks. Empty
 * when nothing matches.
 */
export function slashSections(query: string, blocks: readonly BlockOption[]): BlockSection[] {
  if (!query) return groupBlocks(blocks);
  const matches = matchBlocks(query, blocks);
  return matches.length > 0 ? [{ label: null, blocks: matches }] : [];
}

/** This many letters after the first one that matches nothing, the menu closes. */
const LETTERS_WITHOUT_MATCH = 3;

/**
 * Whether the "/" at `from`, typed on up to `to`, opens the menu. Not in code,
 * where a "/" is a "/". And not once someone types on past a word that matches
 * nothing: they are writing, not looking for a block.
 */
export function opensSlashMenu(doc: Node, from: number, to: number, blocks: readonly BlockOption[]): boolean {
  if (doc.resolve(from).parent.type.spec.code) return false;
  const { code } = doc.type.schema.marks;
  if (code && doc.rangeHasMark(from, to, code)) return false;
  const query = doc.textBetween(from + 1, to);
  return matchBlocks(query.slice(0, -LETTERS_WITHOUT_MATCH), blocks).length > 0;
}
