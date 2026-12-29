import { flushSync } from "react-dom";
import { foldedSectionAround } from "@/lib/cms/editor/dom-marks";

/** Scrolls to something in the editor, and first opens the guide section it is folded away in. */
export function showPlace(
  target: Element,
  unfold?: (sectionId: string) => void,
  blockFor: (size: DOMRect) => ScrollLogicalPosition = () => "start",
): void {
  const folded = foldedSectionAround(target);
  // It can't be scrolled to or focused before it is back on screen.
  if (folded && unfold) flushSync(() => unfold(folded));
  const smooth = !window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  target.scrollIntoView({ behavior: smooth ? "smooth" : "auto", block: blockFor(target.getBoundingClientRect()) });
}
