// Pure: what the draft preview page says and does around the article itself.

/** The line above a preview. A live post's page is up already, only this version of it may not be. */
export function previewNotice(live: boolean): string {
  return live
    ? "Draft preview. This is live already, but this version can have changes that aren't. Only people with this link can see it."
    : "Draft preview. This isn't published, and only people with this link can see it.";
}

/** The line above the live version, shown next to the draft. */
export const LIVE_NOTICE = "This is what's on the site now. Changes in the draft aren't in it.";

/** Whether the editor's pane (or any other frame) asked for this page. Without the header: no. */
export function isFramed(headers: Pick<Headers, "get">): boolean {
  return headers.get("sec-fetch-dest") === "iframe";
}

/**
 * Whether this is for the page in the editor's pane: the first load, or a
 * refresh in place, which is a fetch and doesn't say it's for a frame. A
 * preview that someone opens by itself is neither.
 */
export function forEditorPane(headers: Pick<Headers, "get">): boolean {
  return isFramed(headers) || headers.get("sec-fetch-dest") === "empty";
}

type Address = Pick<URL, "origin" | "pathname" | "search" | "hash">;

/** "/preview/<token>": the same for a preview and its sharing page. */
const previewOf = (path: string) => path.split("/").slice(0, 3).join("/");

/** Whether a link goes somewhere else than another spot on the page it's on, or the other page of this preview. */
export function leavesPage(link: Address, page: Address): boolean {
  const otherPage = link.pathname !== page.pathname && previewOf(link.pathname) === previewOf(page.pathname);
  if (link.origin === page.origin && otherPage) return false;
  const samePage = link.origin === page.origin && link.pathname === page.pathname && link.search === page.search;
  return !samePage || link.hash === "";
}
