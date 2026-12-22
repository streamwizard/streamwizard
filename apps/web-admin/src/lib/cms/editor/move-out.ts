import { NodeSelection, Selection } from "@tiptap/pm/state";
import type { EditorView } from "@tiptap/pm/view";

type DragView = Pick<EditorView, "state" | "dispatch" | "dragging" | "isDestroyed">;

/** What is being dragged out of `source`. A block can be dragged without being selected. */
function draggedRange(source: DragView): { from: number; to: number } {
  // Set by ProseMirror when it isn't the selection that is dragged. Not in its types.
  const { node } = (source.dragging ?? {}) as { node?: NodeSelection };
  const { from, to } = node ?? source.state.selection;
  return { from, to };
}

/**
 * Finishes a drag from `source` to another editor (a guide's sections are
 * separate ones): what landed in `target` leaves `source`. Tiptap does this
 * too, but it deletes whatever is selected several times over, so with nothing
 * but a caret in `source` it has nothing left to delete.
 */
export function moveOut(source: DragView, target: Pick<EditorView, "state">) {
  if (source.isDestroyed) return;
  const { from, to } = draggedRange(source);
  // The drag ends here. The dragged element is about to be removed, and then its
  // dragend never comes: the next drop from outside would count as this drag.
  source.dragging = null;
  const { doc, tr } = source.state;
  const caret = Selection.findFrom(doc.resolve(to), 1, true) ?? Selection.findFrom(doc.resolve(from), -1, true);
  source.dispatch(tr.setSelection(caret ?? NodeSelection.create(doc, from)));
  if (!caret) return;
  const before = target.state.doc;
  // ProseMirror puts the content in right after this event handler.
  setTimeout(() => {
    if (!source.isDestroyed && !target.state.doc.eq(before)) source.dispatch(source.state.tr.delete(from, to));
  });
}
