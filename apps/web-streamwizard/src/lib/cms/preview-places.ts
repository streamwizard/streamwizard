import { findPlace, samePosition } from "@repo/cms/publish/find-place";
import type { PostPlace } from "@repo/schemas/cms-preview-messages";

// Clicks and the cursor, on the preview's side of the pane. Takes only the
// parts of the window it needs, so a test can stand in for it.

const PLACED = "[data-place]";
const CURRENT = "data-place-current";
/** Someone who used the preview this short ago is looking around in it: don't scroll it for them. */
const HANDS_OFF_MS = 1000;
/** What the site's header covers at the top. */
const HEADER = 96;
/** What someone does to look around: a scroll of ours fires none of these. */
const BY_HAND = ["wheel", "touchmove", "pointerdown", "keydown"] as const;

type PlacesPage = Pick<Window, "innerHeight" | "scrollY" | "scrollTo" | "performance"> & {
  document: Pick<Document, "addEventListener" | "removeEventListener" | "querySelectorAll" | "getSelection">;
};

const readPlace = (element: Element) => JSON.parse(element.getAttribute("data-place")!) as PostPlace;

/** The block a click is in. Beside the text of a list item or a cell counts too. */
function clickedPlace(target: Element): PostPlace | null {
  const placed = target.closest(PLACED) ?? target.closest("li, td, th, [role=note]")?.querySelector(PLACED);
  return placed ? readPlace(placed) : null;
}

interface Places {
  /** The cursor in the editor is here now. */
  point: (place: PostPlace | null) => void;
  stop: () => void;
}

/**
 * Hands over the place of each block that is clicked, and marks the one the
 * cursor is in. It scrolls there only when the cursor went somewhere that is
 * off screen, and never moves the focus.
 */
export function connectPlaces(page: PlacesPage, pick: (place: PostPlace) => void): Places {
  const { document, performance } = page;
  // An editor from before this doesn't say where its cursor is. Clicks do what they always did there.
  let heard = false;
  let last: { place: PostPlace; found: boolean; at: number } | null = null;
  let byHandAt = -Infinity;

  const byHand = () => void (byHandAt = performance.now());
  const click = (event: MouseEvent) => {
    // Enter on a link or button has no detail. That one opens it, and so does a click with a key held.
    if (!heard || event.detail === 0 || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
    // Text that was just selected, to copy it.
    if (document.getSelection()?.isCollapsed === false) return;
    const target = event.target as Element;
    const place = clickedPlace(target);
    if (!place) return;
    if (target.closest("a")) event.preventDefault();
    pick(place);
  };

  const point = (place: PostPlace | null) => {
    const first = !heard;
    heard = true;
    for (const marked of document.querySelectorAll(`[${CURRENT}]`)) marked.removeAttribute(CURRENT);
    if (!place) return void (last = null);
    const elements = [...document.querySelectorAll(PLACED)];
    const element = elements[findPlace(elements.map(readPlace), place)];
    element?.setAttribute(CURRENT, "");

    const now = performance.now();
    const waiting = last !== null && samePosition(last.place, place) ? last : null;
    let follow = now - byHandAt > HANDS_OFF_MS;
    // A new paragraph is only here after the save. By then someone may have scrolled on.
    if (waiting) follow = !waiting.found && byHandAt < waiting.at;
    // A page that loaded again put back how far it was scrolled.
    else if (first) follow = page.scrollY === 0;
    last = { place, found: element !== undefined, at: waiting?.at ?? now };
    if (!element || !follow) return;

    const { top, bottom, height } = element.getBoundingClientRect();
    if (bottom > HEADER && top < page.innerHeight) return;
    // In the middle, or at the top when it is too tall for that. Not with
    // scrollIntoView: that scrolls the editor around this page too. And at once:
    // while the pane is off screen, on a phone, the browser holds an animation
    // until someone gets there.
    const above = height > page.innerHeight / 2 ? HEADER : (page.innerHeight - height) / 2;
    page.scrollTo({ top: page.scrollY + top - above, behavior: "instant" });
  };

  for (const type of BY_HAND) document.addEventListener(type, byHand, { capture: true, passive: true });
  // On the way down: next/link leaves a click alone that is taken already.
  document.addEventListener("click", click, true);
  return {
    point,
    stop: () => {
      for (const type of BY_HAND) document.removeEventListener(type, byHand, true);
      document.removeEventListener("click", click, true);
    },
  };
}
