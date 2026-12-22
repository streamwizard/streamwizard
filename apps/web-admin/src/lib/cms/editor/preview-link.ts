// What the preview pane and the Share dialog do with a preview link. Pure:
// saving and making the link come in as functions, the time as a number.

/** A pane link works for an hour. Extended a bit before that, so it never runs out on screen. */
export const RENEW_PREVIEW_AFTER_MS = 50 * 60 * 1000;
const PREVIEW_LINK_ENDS_MS = 60 * 60 * 1000;

/** The page the pane shows. */
export interface PreviewFrame {
  url: string;
  /** The link's id, to extend it with. */
  linkId: string;
  /** When the link was made, or last extended. */
  at: number;
  /** Which of the pane's links this is. A higher number wanted means this one stopped working. */
  renewal: number;
}

/** False when the link is about to run out, and has to be extended or replaced first. */
export function linkWorks(frame: PreviewFrame, now: number): boolean {
  return now - frame.at < RENEW_PREVIEW_AFTER_MS;
}

/** True for the last minutes too, when a new link is due but the page still loads. */
export function linkStillOpens(frame: PreviewFrame, now: number): boolean {
  return now - frame.at < PREVIEW_LINK_ENDS_MS;
}

/**
 * What the pane shows: the draft, how the draft looks in lists, link previews
 * and search results, or the version readers see now.
 */
export type PreviewView = "page" | "sharing" | "live";

export function previewSrc(frame: PreviewFrame, view: PreviewView): string {
  return view === "page" ? frame.url : `${frame.url}/${view}`;
}

export const UNSAVED_SHARE = "Your latest changes aren't saved, so the link would show an older draft. Fix that first.";

/** Makes a link to share, but only when it would show what's on screen. */
export async function linkToSavedDraft<T>(
  flush: () => Promise<boolean>,
  makeLink: () => Promise<T>,
): Promise<T | { error: string; url: null; link: null }> {
  if (!(await flush())) return { error: UNSAVED_SHARE, url: null, link: null };
  return makeLink();
}
