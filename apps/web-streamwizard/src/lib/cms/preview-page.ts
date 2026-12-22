// Pure: what the draft preview page says and does around the article itself.

/** The line above a preview. A live post's page is up already, only this version of it may not be. */
export function previewNotice(live: boolean): string {
  return live
    ? "Draft preview. This is live already, but this version can have changes that aren't. Only people with this link can see it."
    : "Draft preview. This isn't published, and only people with this link can see it.";
}

type Address = Pick<URL, "origin" | "pathname" | "search" | "hash">;

/** Whether a link goes somewhere else than another spot on the page it's on. */
export function leavesPage(link: Address, page: Address): boolean {
  const samePage = link.origin === page.origin && link.pathname === page.pathname && link.search === page.search;
  return !samePage || link.hash === "";
}
