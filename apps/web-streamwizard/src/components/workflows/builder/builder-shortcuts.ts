/** Where a key press lands: a text box, the canvas (or nothing at all), or another control such as a dropdown or a switch. */
export type KeyFocus = "typing" | "canvas" | "elsewhere";

type KeyPress = Pick<KeyboardEvent, "key" | "ctrlKey" | "metaKey" | "shiftKey" | "defaultPrevented">;

/** What a key press in the builder does. `layerOpen`: a dialog, dropdown or menu is open above the page, and the keys are its. */
export function builderShortcut(e: KeyPress, focus: KeyFocus, layerOpen: boolean): "undo" | "deselect" | "remove" | null {
  if (focus === "typing" || layerOpen) return null;
  if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "z" && !e.shiftKey) return "undo";
  // A dropdown that just closed on this Escape has prevented it.
  if (e.key === "Escape") return e.defaultPrevented ? null : "deselect";
  // `defaultPrevented` says nothing here: the canvas library prevents every Backspace on the page.
  if (e.key === "Delete" || e.key === "Backspace") return focus === "canvas" ? "remove" : null;
  return null;
}

export function keyFocus(target: EventTarget | null): KeyFocus {
  // No element, or the page itself: nothing has the focus.
  if (!(target instanceof HTMLElement) || target === document.body || target === document.documentElement) return "canvas";
  if (target.isContentEditable || ["INPUT", "TEXTAREA", "SELECT"].includes(target.tagName)) return "typing";
  return target.closest(".react-flow") ? "canvas" : "elsewhere";
}

const OPEN_LAYER = ["dialog", "alertdialog", "menu", "listbox"].map((role) => `[role="${role}"][data-state="open"]`).join(",");

export function hasOpenLayer(): boolean {
  return document.querySelector(OPEN_LAYER) !== null;
}
