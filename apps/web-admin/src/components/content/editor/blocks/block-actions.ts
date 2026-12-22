import type { Editor } from "@tiptap/core";
import { closeHistory } from "@tiptap/pm/history";
import { toast } from "sonner";
import { announce } from "@/lib/cms/editor/announce";
import { deleteBlock, duplicateBlock, moveBlock } from "@/lib/cms/editor/block-edits";
import { blockOf, blockUnavailable } from "@/lib/cms/editor/blocks";
import { offerUndo } from "./undo-toast";

// What can be done to a whole block, from the grip beside it, the toolbar and
// the keyboard. All three come through here, so they do and say the same.

export type BlockAction = "moveUp" | "moveDown" | "duplicate" | "delete";

/** The keys, as the menus show them. block-keys.ts binds them. */
export const BLOCK_SHORTCUTS: Record<BlockAction, string> = {
  moveUp: "Alt Shift ↑",
  moveDown: "Alt Shift ↓",
  duplicate: "Ctrl D",
  delete: "Alt Shift Backspace",
};

/** With a selection over several blocks, or none to begin with. */
export const NO_BLOCK = "Put the cursor in one block first";

/** One toast for what can't be done, however often the key is pressed. */
const REFUSED_TOAST = "block-refused";

interface BlockPlace {
  /** What a writer calls it: "Table", "Heading". */
  name: string;
  /** Its place in the text, from 1. */
  number: number;
  /** How many blocks there are. */
  count: number;
  /** What can't be done to it here. */
  cannot: ReadonlySet<BlockAction>;
}

/** The block that starts at `pos`, or null when there is none. */
export function blockPlace({ state }: Editor, pos: number | null): BlockPlace | null {
  const node = pos === null ? null : state.doc.nodeAt(pos);
  if (pos === null || !node) return null;
  const number = state.doc.resolve(pos).index() + 1;
  const count = state.doc.childCount;
  const block = blockOf(node);
  const cannot = new Set<BlockAction>();
  if (number === 1) cannot.add("moveUp");
  if (number === count) cannot.add("moveDown");
  // It is in the document, so a block a page holds once can't have a copy.
  if (block && blockUnavailable(block.id, () => true)) cannot.add("duplicate");
  return { name: block?.label ?? "Block", number, count, cannot };
}

/** Does it, as a step of its own for undo, and says so to whoever can't see it. */
export function runBlockAction(editor: Editor, action: BlockAction, pos: number | null): void {
  // From a menu that was open when the post was locked.
  if (!editor.isEditable) return;
  const place = blockPlace(editor, pos);
  if (pos === null || !place) return void toast.message(`${NO_BLOCK}.`, { id: REFUSED_TOAST });
  const { name, number, count, cannot } = place;
  if (cannot.has(action)) {
    if (action === "duplicate") toast.message(`A page can only have one ${name} block.`, { id: REFUSED_TOAST });
    else announce(`${name} is already the ${action === "moveUp" ? "first" : "last"} block.`);
    return;
  }
  const { tr } = editor.state;
  closeHistory(tr);
  switch (action) {
    case "moveUp":
    case "moveDown": {
      const direction = action === "moveUp" ? -1 : 1;
      moveBlock(tr, pos, direction);
      editor.view.dispatch(tr);
      return announce(`${name} moved ${direction === -1 ? "up" : "down"}. Block ${number + direction} of ${count}.`);
    }
    case "duplicate":
      duplicateBlock(tr, pos);
      editor.view.dispatch(tr);
      return announce(`${name} duplicated.`);
    case "delete":
      deleteBlock(tr, pos);
      editor.view.dispatch(tr);
      return offerUndo(editor, `${name} deleted.`);
  }
}
