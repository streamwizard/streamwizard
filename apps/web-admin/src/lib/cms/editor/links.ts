import { sanitizeHref } from "@repo/cms";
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

/** `siteUrl`: the public site, for links that are only a path. Null when it isn't known here. */
export function describeLink(href: string, targets: readonly LinkTarget[], siteUrl: string | null): LinkDescription {
  const clean = sanitizeHref(href);
  if (!clean) return { title: href, note: "This link doesn't work", open: null };
  const target = targets.find((one) => one.href === clean);

  if (clean.startsWith("#")) return { title: target?.label ?? clean, note: "On this page", open: null };
  if (clean.startsWith("/")) {
    // "/guides/obs#audio" is a place in "/guides/obs".
    const page = target ?? targets.find((one) => one.href === clean.split(/[?#]/)[0]);
    if (page?.live === false) return { title: page.label, note: "Not live yet", open: null };
    return { title: page?.label ?? clean, note: null, open: siteUrl && new URL(clean, siteUrl).toString() };
  }
  const url = new URL(clean);
  if (url.protocol === "mailto:") return { title: url.pathname, note: "Email", open: clean };
  const path = url.pathname === "/" ? "" : url.pathname;
  return { title: url.host.replace(/^www\./, "") + path, note: null, open: clean };
}
