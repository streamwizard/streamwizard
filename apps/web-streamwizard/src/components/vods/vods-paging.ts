import type { TwitchVideo } from "@/types/twitch-video";

/** The page of VODs on screen. `cursor` opens the next one; `cursorHistory` holds the cursors that led here. */
export interface VodsPage {
  videos: TwitchVideo[];
  cursor?: string;
  cursorHistory: string[];
}

type FetchedPage = Pick<VodsPage, "videos" | "cursor">;

/**
 * What to show after Next. Twitch can send a cursor on the last page too: the
 * page behind it is empty, so we stay where we are and there is no next page.
 */
export function nextPage(current: VodsPage, openedWith: string, fetched: FetchedPage): VodsPage {
  if (fetched.videos.length === 0) return { ...current, cursor: undefined };
  return { videos: fetched.videos, cursor: fetched.cursor, cursorHistory: [...current.cursorHistory, openedWith] };
}

/**
 * What to show after Previous. A page that is empty by now (its videos were
 * deleted) is skipped, unless it's the first: then there are no videos at all.
 */
export function previousPage(current: VodsPage, fetched: FetchedPage): VodsPage {
  const cursorHistory = current.cursorHistory.slice(0, -1);
  if (fetched.videos.length === 0 && cursorHistory.length > 0) return { ...current, cursorHistory };
  return { videos: fetched.videos, cursor: fetched.cursor, cursorHistory };
}
