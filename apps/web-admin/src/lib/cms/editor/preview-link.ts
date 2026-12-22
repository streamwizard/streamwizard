// What the preview pane and the Share dialog do with a preview link. Pure:
// saving and making the link come in as functions, the time as a number.

/** A pane link works for an hour. Extended a bit before that, so it never runs out on screen. */
export const RENEW_PREVIEW_AFTER_MS = 50 * 60 * 1000;

/** The page the pane shows. */
export interface PreviewFrame {
  url: string;
  /** The link's id, to extend it with. */
  linkId: string;
  /** When the link was made, or last extended. */
  at: number;
  /** The save it was loaded after: a new one loads the page again. */
  save: number;
}

/** The frame to load after a save, or null when its link is too old and a new one has to come first. */
export function frameAfterSave(frame: PreviewFrame | null, save: number, now: number): PreviewFrame | null {
  return frame && now - frame.at < RENEW_PREVIEW_AFTER_MS ? { ...frame, save } : null;
}

/** What the pane shows of the draft: the post, or how it looks in lists, link previews and search results. */
export type PreviewView = "page" | "sharing";

export function previewSrc(frame: PreviewFrame, view: PreviewView): string {
  return view === "sharing" ? `${frame.url}/sharing` : frame.url;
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
