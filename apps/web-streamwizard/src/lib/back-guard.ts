/** The browser's history, as far as the guard needs it. */
export type HistoryView = {
  /** Where in the tab's history we are now. */
  index(): number;
  path(): string;
  go(delta: number): void;
};

/**
 * Holds Back and Forward on a page with unsaved work. The browser has already
 * moved when it says so, so the guard hides the move from the app, goes back
 * to where the page was, and asks. Returns whether to hide this move.
 */
export function createBackGuard(view: HistoryView, ask: (leave: () => void) => void): () => boolean {
  let home = view.index();
  const path = view.path();
  let away = false;
  let leaving = false;
  return () => {
    if (leaving) return false;
    const at = view.index();
    if (at === home) {
      // Back from a hidden move: the app never knew we left.
      const wasAway = away;
      away = false;
      return wasAway;
    }
    if (view.path() === path) {
      // Another entry of the same page: nothing is lost.
      home = at;
      return false;
    }
    away = true;
    view.go(home - at);
    ask(() => {
      leaving = true;
      view.go(at - home);
    });
    return true;
  };
}

/** The guard of the page that has unsaved work now. */
let guard: (() => boolean) | null = null;

/**
 * Called once, from `instrumentation-client`. The browser tells its listeners
 * in the order they signed up, so this has to be there before the router's.
 */
export function listenForBack(): void {
  window.addEventListener("popstate", (e) => {
    if (guard?.()) e.stopImmediatePropagation();
  });
}

/** Puts a guard on Back and Forward; the answer takes it off. */
export function setBackGuard(next: () => boolean): () => void {
  guard = next;
  return () => {
    if (guard === next) guard = null;
  };
}
