import { SECTION_TITLE } from "./dom-marks";

// Changes the layout around the text without moving the text: the line someone
// is on stays at the same height on the screen, also when the lines above it
// wrap in another way.

/** The header and the toolbar stay at the top of the screen: the text starts below them. The same 7rem as in globals.css. */
const TEXT_TOP = 112;
const BLOCKS = `.ProseMirror > *, ${SECTION_TITLE}`;

const onScreen = (top: number) => top >= TEXT_TOP && top < window.innerHeight;

/** Where the cursor is on the screen. Null when it isn't in the column. */
function cursorTop(column: HTMLElement): number | null {
  const active = document.activeElement;
  // The browser doesn't say where in a field the cursor is.
  if (active?.matches("input, textarea") && column.contains(active)) return active.getBoundingClientRect().top;
  const selection = window.getSelection();
  const node = selection?.focusNode;
  if (!selection || !node || !column.contains(node)) return null;
  const range = document.createRange();
  range.setStart(node, selection.focusOffset);
  // An empty line has no text to measure, so that is the line itself.
  const box = range.getClientRects()[0] ?? (node instanceof Element ? node : node.parentElement)?.getBoundingClientRect();
  return box?.top ?? null;
}

/** The first block on the screen, for when the cursor isn't on it. */
function firstBlock(column: HTMLElement): (() => number) | null {
  const block = [...column.querySelectorAll(BLOCKS)].find((one) => {
    const box = one.getBoundingClientRect();
    return box.height > 0 && box.bottom > TEXT_TOP;
  });
  return block ? () => block.getBoundingClientRect().top : null;
}

/** `change` has to be on the page when it returns. */
export function keepLine(column: HTMLElement, change: () => void): void {
  const top = cursorTop(column);
  const writing = top !== null && onScreen(top);
  const line = writing ? () => cursorTop(column) : firstBlock(column);
  const before = line?.() ?? null;
  // The browser has its own way to keep the text in place, which would move it a second time.
  const page = document.documentElement;
  page.style.overflowAnchor = "none";
  column.style.paddingTop = "";
  change();
  const after = line?.() ?? null;
  if (before !== null && after !== null) {
    const scroll = window.scrollY + after - before;
    // Near the top there can be less above the text than there was. Only a line someone is on is worth a gap there.
    if (scroll < 0 && writing) column.style.paddingTop = `${-scroll}px`;
    window.scrollTo({ top: Math.max(0, scroll), behavior: "instant" });
  }
  requestAnimationFrame(() => {
    page.style.overflowAnchor = "";
  });
}
