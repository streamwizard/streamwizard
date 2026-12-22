import { CONTENT_TYPE_IDS, CONTENT_TYPES, type ContentType } from "./content-types";
import { isValidSlug } from "./slug";
import type { PublicFootprint } from "./tags";

// Public URLs of posts. The site's routes, web-admin's "View on
// site" links and the log channel all build them here, so they can't drift.

export const CONTENT_BASE_PATHS = Object.fromEntries(
  CONTENT_TYPE_IDS.map((type) => [type, CONTENT_TYPES[type].basePath]),
) as Record<ContentType, string>;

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

/** The index of a type ("/blog") or a post under it. What the revalidate endpoint lets callers ping IndexNow for. */
export function isContentPath(path: string): boolean {
  return Object.values(CONTENT_BASE_PATHS).some(
    (base) => path === base || (path.startsWith(`${base}/`) && isValidSlug(path.slice(base.length + 1))),
  );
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
