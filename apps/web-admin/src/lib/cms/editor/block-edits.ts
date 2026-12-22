import type { Node } from "@tiptap/pm/model";
import { NodeSelection, Selection, TextSelection, type EditorState, type Transaction } from "@tiptap/pm/state";

// What the block handle, the editor's keys and the toolbar do to whole blocks.
// Transactions only, no view, so all of it is tested without a browser.

/** 1 towards the end of the document, -1 towards the start. */
export type Direction = -1 | 1;

/** Where the outermost block around the selection starts, or null when it spans several. */
export function outerBlockPos({ doc, selection }: Pick<EditorState, "doc" | "selection">): number | null {
  const { $from, to } = selection;
  const pos = $from.depth === 0 ? $from.pos : $from.before(1);
  const block = doc.nodeAt(pos);
  return block && to <= pos + block.nodeSize ? pos : null;
}

/**
 * Moves the block at `pos` past the one next to it. False, and nothing
 * happens, when there is none. The caret ends up in the moved block.
 */
export function moveBlock(tr: Transaction, pos: number, direction: Direction): boolean {
  const $pos = tr.doc.resolve(pos);
  const block = $pos.nodeAfter;
  const neighbour = $pos.parent.maybeChild($pos.index() + direction);
  if (!block || !neighbour) return false;

  // The neighbour is what crosses over, so everything that points into the
  // block (the caret, the handle beside it) stays with it.
  const end = pos + block.nodeSize;
  if (direction === 1) tr.delete(end, end + neighbour.nodeSize).insert(pos, neighbour);
  else tr.delete(pos - neighbour.nodeSize, pos).insert(end - neighbour.nodeSize, neighbour);

  const moved = pos + direction * neighbour.nodeSize;
  const { from, to } = tr.selection;
  if (from < moved || to > moved + block.nodeSize) {
    tr.setSelection(
      block.isAtom ? NodeSelection.create(tr.doc, moved) : Selection.near(tr.doc.resolve(moved + 1)),
    );
  }
  tr.scrollIntoView();
  return true;
}

/** Puts a copy of the block at `pos` below it, with the caret at the end of the copy. */
export function duplicateBlock(tr: Transaction, pos: number): boolean {
  const block = tr.doc.nodeAt(pos);
  if (!block) return false;
  const copy = pos + block.nodeSize;
  tr.insert(copy, block);
  tr.setSelection(Selection.near(tr.doc.resolve(copy + block.nodeSize), -1)).scrollIntoView();
  return true;
}

/** Takes the block at `pos` out. The caret goes where it was. */
export function deleteBlock(tr: Transaction, pos: number): boolean {
  const block = tr.doc.nodeAt(pos);
  if (!block) return false;
  tr.delete(pos, pos + block.nodeSize);
  tr.setSelection(Selection.near(tr.doc.resolve(Math.min(pos, tr.doc.content.size)))).scrollIntoView();
  return true;
}

/** An image, a video or a challenge block: it can't be typed in, and it holds more than what shows. */
function isAtomBlock(node: Node | null | undefined): node is Node {
  return node?.type.spec.atom === true && node.isBlock;
}

/**
 * Selects the image (or other atom block) right next to the caret, for a
 * Backspace or Delete that would otherwise take it away at once. Null when
 * there is none, and on an empty line: there the key removes the line and
 * selects the block by itself.
 */
export function selectAtomBeside({ doc, selection, tr }: EditorState, direction: Direction): Transaction | null {
  if (!(selection instanceof TextSelection) || !selection.$cursor) return null;
  const { $cursor } = selection;
  const { size } = $cursor.parent.content;
  if (size === 0 || $cursor.parentOffset !== (direction === -1 ? 0 : size)) return null;

  const $edge = doc.resolve(direction === -1 ? $cursor.before() : $cursor.after());
  const beside = direction === -1 ? $edge.nodeBefore : $edge.nodeAfter;
  if (!isAtomBlock(beside)) return null;
  const pos = direction === -1 ? $edge.pos - beside.nodeSize : $edge.pos;
  return tr.setSelection(NodeSelection.create(doc, pos)).scrollIntoView();
}

/** Puts `text` in a new paragraph below the selected atom block. Null when the selection isn't exactly one. */
export function typeBelowAtom({ doc, schema, selection, tr }: EditorState, text: string): Transaction | null {
  const { from, to } = selection;
  const selected = doc.nodeAt(from);
  if (!isAtomBlock(selected) || to !== from + selected.nodeSize) return null;
  tr.insert(to, schema.nodes.paragraph!.create(null, text ? schema.text(text) : null));
  return tr.setSelection(TextSelection.create(tr.doc, to + 1 + text.length)).scrollIntoView();
}

/** Takes away the callout around the selection, whatever its kind, and keeps what is in it. */
export function removeCallout(tr: Transaction): boolean {
  const { from, to } = tr.selection;
  const callouts: { from: number; to: number }[] = [];
  tr.doc.nodesBetween(from, to, (node, pos) => {
    if (node.type.name !== "callout") return;
    // Of one inside another, only the inner one.
    const outer = callouts.at(-1);
    if (outer && pos < outer.to) callouts.pop();
    callouts.push({ from: pos, to: pos + node.nodeSize });
  });
  // Back to front, so earlier positions stay valid.
  for (const callout of callouts.reverse()) {
    const range = tr.doc.resolve(callout.from + 1).blockRange(tr.doc.resolve(callout.to - 1));
    if (range) tr.lift(range, range.depth - 1);
  }
  return callouts.length > 0;
}
