import { hrefAt, sanitizeHref, type PostLink } from "@repo/cms";
import { straightQuotes } from "@repo/cms/quotes";

// What a link in a post points at, in words, and what the link dialog's one
// field means: an address, or words to find a page by.

/** A page a link can point to, offered by the link dialog's search. */
export interface LinkTarget {
  label: string;
  href: string;
  /** "Guide", "Blog post · not live", "On this page", … */
  hint: string;
  /** False for a post that has no page yet. */
  live?: boolean;
  /** For a post. */
  postId?: string;
}

export interface LinkDescription {
  /** The page's title, or else the website. */
  title: string;
  /** What kind of link it is, or what's wrong with it. */
  note: string | null;
  /** Where "Open" goes. Null when there is nothing to open. */
  open: string | null;
}

const MAX_MATCHES = 6;

/** Typed text that already looks like an address, rather than words to search for. */
export function looksLikeAddress(typed: string): boolean {
  return /^(#|\/|[a-z][a-z0-9+.-]*:)/i.test(typed) || /^\S+\.[a-z]{2,}([/?#:]\S*)?$/i.test(typed);
}

export function matchTargets(targets: readonly LinkTarget[], query: string): LinkTarget[] {
  const plain = (text: string) => straightQuotes(text).toLowerCase();
  const words = plain(query).split(/\s+/);
  return targets.filter(({ label }) => words.every((word) => plain(label).includes(word))).slice(0, MAX_MATCHES);
}

/** The page a link goes to by its address. "/guides/obs#audio" is a place in "/guides/obs". */
function targetAt(href: string, targets: readonly LinkTarget[]): LinkTarget | undefined {
  return targets.find((one) => one.href === href) ?? targets.find((one) => one.href === href.split(/[?#]/)[0]);
}

const postOf = ({ postId }: PostLink, targets: readonly LinkTarget[]) =>
  postId ? targets.find((one) => one.postId === postId) : undefined;

/** The address the site gives a link: a live post's own, also when the link was made before a rename. */
export function currentHref(link: PostLink, targets: readonly LinkTarget[]): string {
  const post = postOf(link, targets);
  return post?.live ? hrefAt(link.href, post.href) : link.href;
}

/** A typed address with the post that lives there. The save finds the ones this doesn't know. */
export function linkToAddress(href: string, targets: readonly LinkTarget[]): PostLink {
  return { href, postId: targetAt(href, targets)?.postId };
}

/** `siteUrl`: the public site, for links that are only a path. Null when it isn't known here. */
export function describeLink(link: PostLink, targets: readonly LinkTarget[], siteUrl: string | null): LinkDescription {
  const clean = sanitizeHref(currentHref(link, targets));
  if (!clean) return { title: link.href, note: "This link doesn't work", open: null };
  const post = postOf(link, targets);
  const target = post ?? targetAt(clean, targets);

  if (clean.startsWith("#")) return { title: target?.label ?? clean, note: "On this page", open: null };
  if (post || clean.startsWith("/")) {
    if (target?.live === false) return { title: target.label, note: "Not live yet", open: null };
    return { title: target?.label ?? clean, note: null, open: siteUrl && new URL(clean, siteUrl).toString() };
  }
  const url = new URL(clean);
  if (url.protocol === "mailto:") return { title: url.pathname, note: "Email", open: clean };
  const path = url.pathname === "/" ? "" : url.pathname;
  return { title: url.host.replace(/^www\./, "") + path, note: null, open: clean };
}
