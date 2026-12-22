import type { PreviewShown } from "@repo/schemas/cms-preview-messages";
import type { AutosaveStatus } from "@/hooks/use-autosave";
import type { PreviewView } from "@/lib/cms/editor/preview-link";

// Whether the preview next to the editor shows what was saved last, and what to
// do when it doesn't. A page that answers gets the new draft in place. One that
// doesn't (a site from before these messages, a failed load) is loaded again
// after each save. Nothing here claims more than the page itself has said.

export interface PreviewSync {
  view: PreviewView;
  /** The lock_version the editor's last save ended on. */
  saved: number;
  /** What the page said is on screen. Null until it says something. */
  shows: PreviewShown | null;
  /** `lost`: tried what there is to try, and still no word that the last save is in. */
  phase: "loading" | "open" | "refreshing" | "lost";
  /** A page of this site has answered, so the next one is worth waiting for. */
  heard: boolean;
  /** The site has a page for the live version. */
  hasLive: boolean;
  /** This save has already led to a second try, by loading the page again. */
  retried: boolean;
  /** This link has shown the draft. One that never did isn't replaced by itself. */
  worked: boolean;
  /** Goes up when the page has to load again. */
  loads: number;
  /** Goes up when the page has to be asked for the new draft. */
  asks: number;
  /** Goes up when a new link has to be made. */
  renewals: number;
}

export type PreviewEvent =
  | { type: "saved"; version: number }
  /** A new link is there, for a draft that was at this version. */
  | { type: "linked"; version: number }
  /** The admin picked another page of the preview. */
  | { type: "view"; view: PreviewView }
  /** "Try again". */
  | { type: "reload" }
  | { type: "ready"; live: boolean }
  | { type: "shown"; shows: PreviewShown }
  | { type: "timeout" }
  /** The link can't be extended anymore. */
  | { type: "ended" };

export function startPreview(version: number): PreviewSync {
  return {
    view: "page",
    saved: version,
    shows: null,
    phase: "loading",
    heard: false,
    hasLive: false,
    retried: false,
    worked: false,
    loads: 0,
    asks: 0,
    renewals: 0,
  };
}

const load = (state: PreviewSync): PreviewSync => ({ ...state, phase: "loading", shows: null, loads: state.loads + 1 });
const ask = (state: PreviewSync): PreviewSync => ({ ...state, phase: "refreshing", asks: state.asks + 1 });
const renew = (state: PreviewSync): PreviewSync => ({ ...state, phase: "loading", renewals: state.renewals + 1 });

export function previewSync(state: PreviewSync, event: PreviewEvent): PreviewSync {
  switch (event.type) {
    case "saved": {
      if (event.version === state.saved) return state;
      const next = { ...state, saved: event.version, retried: false };
      // A save changes the draft only.
      if (state.view === "live") return next;
      if (state.phase === "open" || state.phase === "refreshing") return ask(next);
      // Still loading: when it answers, it says which version it has.
      return state.phase === "loading" && state.heard ? next : load(next);
    }
    case "linked":
      return load({ ...state, saved: event.version, retried: false, worked: false });
    case "view":
      return event.view === state.view ? state : load({ ...state, view: event.view, retried: false });
    case "reload":
      return state.shows?.page === "stopped" ? renew(state) : load({ ...state, retried: false });
    case "ready":
      // Also a page that loaded itself again, because a refresh in place failed.
      return { ...state, heard: true, hasLive: event.live, phase: "loading", shows: null };
    case "shown":
      return shown({ ...state, heard: true }, event.shows);
    case "timeout":
      if (state.phase === "refreshing" && !state.retried) return load({ ...state, retried: true });
      return { ...state, phase: "lost" };
    case "ended":
      return renew(state);
  }
}

function shown(state: PreviewSync, shows: PreviewShown): PreviewSync {
  if (shows.page === "stopped") {
    if (state.shows?.page === "stopped") return state;
    return state.worked ? renew({ ...state, shows }) : { ...state, shows, phase: "lost" };
  }
  const next = { ...state, shows, worked: true };
  // The live version has no saves to keep up with. Anything else is the page before this one.
  if (state.view === "live" || shows.page === "live")
    return state.view === "live" && shows.page === "live" ? { ...next, phase: "open" } : state;
  if (shows.lockVersion >= state.saved) return { ...next, phase: "open" };
  // Older than the last save. Already asked: the answer is on its way.
  if (state.phase === "refreshing") return next;
  return state.retried || state.phase === "lost" ? { ...next, phase: "lost" } : ask(next);
}

interface PreviewStatus {
  text: string;
  /** Worth saying out loud to a screen reader. */
  problem: boolean;
  canRetry: boolean;
}

const UPDATING: PreviewStatus = { text: "Updating…", problem: false, canRetry: false };

/** The line above the preview. Null when the page never said a word: then there's nothing to go on. */
export function previewStatus(sync: PreviewSync, saving: AutosaveStatus): PreviewStatus | null {
  if (!sync.heard) return null;
  if (sync.view === "live") {
    if (sync.phase === "lost") return { text: "Couldn't show the live version.", problem: true, canRetry: true };
    const text = sync.phase === "open" ? "Showing what's on the site now, without your changes" : "Loading…";
    return { text, problem: false, canRetry: false };
  }
  if (saving === "saving") return UPDATING;
  if (saving !== "idle" && saving !== "saved")
    return { text: "Your last changes aren't saved, so they're not in here yet.", problem: true, canRetry: false };
  if (sync.phase === "lost") return { text: "This may not show your latest changes.", problem: true, canRetry: true };
  if (sync.phase !== "open" || sync.shows?.page !== "draft") return UPDATING;
  if (sync.shows.lockVersion > sync.saved)
    return {
      text: "This post was changed somewhere else, so this may not match your editor.",
      problem: true,
      canRetry: false,
    };
  return { text: "Showing your latest changes", problem: false, canRetry: false };
}
