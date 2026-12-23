import type { Editor } from "@tiptap/react";
import { Selection } from "@tiptap/pm/state";
import type { EditorView } from "@tiptap/pm/view";
import type { CheckCode } from "@repo/cms/publish/readiness";
import { selectionAtPlace, type BlockPlace } from "@/lib/cms/editor/check-place";
import { showPlace } from "../show-place";

type Control = HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement | HTMLButtonElement;

/** What takes input in it. Not the buttons in a block's title row: those remove or move it. */
const controlsIn = (holder: HTMLElement) =>
  [...holder.querySelectorAll<Control>("input, textarea, select, button")].filter(
    (control) => !control.disabled && !control.closest("[data-drag-handle]"),
  );

/** Focuses the first control. In a post that is read-only there can be none: then the thing itself. */
export function focusIn(holder: HTMLElement): void {
  const [control] = controlsIn(holder);
  if (!control) holder.tabIndex = -1;
  (control ?? holder).focus({ preventScroll: true });
}

/** To the text, without scrolling. One that can't be edited doesn't take focus by itself. */
export function focusEditor(view: EditorView): void {
  if (view.editable) return view.focus();
  view.dom.tabIndex = -1;
  view.dom.focus({ preventScroll: true });
}

/**
 * Puts the cursor at the place of a check, or just at a place, and scrolls there. Without a place:
 * at the top. False when the text no longer has that place.
 */
export function showInText(
  { view }: Editor,
  code: CheckCode | null,
  place: BlockPlace | null,
  unfold: (sectionId: string) => void,
): boolean {
  const { doc, tr } = view.state;
  const selection = place ? selectionAtPlace(doc, code, place) : null;
  // Only a guide's sections have a title to go to instead.
  if (!selection && place?.section !== undefined) return false;
  view.dispatch(tr.setSelection(selection ?? Selection.atStart(doc)));

  const at = selection && (view.nodeDOM(selection.from) ?? view.domAtPos(selection.from).node);
  const block = at instanceof HTMLElement ? at : (at?.parentElement ?? view.dom);
  // In the middle, with the text around it. The top of something tall would be off screen there.
  showPlace(block, unfold, ({ height }) => (height > window.innerHeight / 2 ? "start" : "center"));
  focusEditor(view);

  if (code === "image_missing_alt") {
    // The bar with its button comes with the selection, a frame later.
    requestAnimationFrame(() => requestAnimationFrame(() => block.querySelector<HTMLElement>("[data-alt-text]")?.click()));
  } else if (place?.node.startsWith("challenge")) {
    // The text cursor can't go in there: the block has fields of its own.
    const unfilled = controlsIn(block).find((control) => code === "download_missing" && control.value.trim() === "");
    if (unfilled) unfilled.focus({ preventScroll: true });
    else focusIn(block);
  }
  return true;
}
