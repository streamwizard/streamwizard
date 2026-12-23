type LinkClick = { button: number; metaKey: boolean; ctrlKey: boolean; shiftKey: boolean; altKey: boolean };
/** `href` is the full address, the way the browser resolves it. */
type ClickedLink = { href: string; target: string; download: string };

/**
 * Where a click on a link would take this tab inside the app ("/dashboard/vods?page=2"),
 * or null when the page stays: a new tab, a download, a link on the same page.
 * Another site is null too, since the browser asks before unloading for that.
 */
export function leavingLink(click: LinkClick, link: ClickedLink, here: string): string | null {
  if (click.button !== 0 || click.metaKey || click.ctrlKey || click.shiftKey || click.altKey) return null;
  if ((link.target && link.target !== "_self") || link.download) return null;
  if (!URL.canParse(link.href)) return null;
  const to = new URL(link.href);
  const from = new URL(here);
  if (to.origin !== from.origin || to.pathname === from.pathname) return null;
  return `${to.pathname}${to.search}${to.hash}`;
}
