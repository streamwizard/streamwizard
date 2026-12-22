import { isValidSlug } from "./slug";
import type { ContentType, PublicFootprint } from "./tags";

// Public URLs of posts and guides. The site's routes, web-admin's "View on
// site" links and the log channel all build them here, so they can't drift.

export const CONTENT_BASE_PATHS: Record<ContentType, string> = {
  blog: "/blog",
  guide: "/guides",
  challenge: "/minecraft-challenges",
};

export function contentIndexPath(type: ContentType): string {
  return CONTENT_BASE_PATHS[type];
}

export function contentPath(type: ContentType, slug: string): string {
  return `${CONTENT_BASE_PATHS[type]}/${encodeURIComponent(slug)}`;
}

/** An author's page: who they are and what they wrote. */
export function authorPath(slug: string): string {
  return `/authors/${encodeURIComponent(slug)}`;
}

/** Everything about one topic, blog posts and guides together. */
export function categoryPath(slug: string): string {
  return `/categories/${encodeURIComponent(slug)}`;
}

/** "/blog", "/guides", "/minecraft-challenges" or a post under one of them. What the revalidate endpoint lets callers ping IndexNow for. */
export function isContentPath(path: string): boolean {
  const match = /^\/(blog|guides|minecraft-challenges)(?:\/([^/]+))?$/.exec(path);
  if (!match) return false;
  return match[2] === undefined || isValidSlug(match[2]);
}

/**
 * The pages to tell IndexNow about when a post goes from `before` to `after`:
 * its address on both sides and the index. A side marked noindex is left out:
 * there is nothing to index there. A post that gets the mark still has its old
 * side, so the search engines come back and find it.
 */
export function pathsForChange(before: PublicFootprint | null, after: PublicFootprint | null): string[] {
  const paths = [before, after].flatMap((side) =>
    side?.slug && !side.noindex ? [contentPath(side.type, side.slug), contentIndexPath(side.type)] : [],
  );
  return [...new Set(paths)];
}
