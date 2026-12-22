import type { EditorState, Transaction } from "@tiptap/pm/state";
import type { AnchorUpdate, HeadingState } from "@/lib/cms/editor/heading-anchors";

// Reads and writes the heading links of one editor from outside it, for PageLinks.

/** `focused`: whether someone is in this editor. Without that its caret holds nothing. */
export function readHeadings({ doc, selection }: EditorState, focused: boolean): HeadingState[] {
  const headings: HeadingState[] = [];
  doc.descendants((node, pos) => {
    if (node.type.name !== "heading") return;
    const holdsSelection = focused && selection.from <= pos + node.nodeSize && selection.to >= pos;
    headings.push({ pos, text: node.textContent, anchor: node.attrs.anchor ?? null, holdsSelection });
  });
  return headings;
}

/** Not something to undo on its own: a link belongs to the edit that made the heading. */
export function writeAnchors(transaction: Transaction, updates: readonly AnchorUpdate[]): Transaction {
  for (const { pos, anchor } of updates) transaction.setNodeAttribute(pos, "anchor", anchor);
  return transaction.setMeta("addToHistory", false);
}
