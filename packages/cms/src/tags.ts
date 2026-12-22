// Cache tags for the public site. Every cached CMS read carries the tags of
// everything it shows, and every change refreshes the tags tagsForChange
// returns. A cached "related posts" or list entry is tagged with each post it
// contains, so changing one post refreshes every place it appears without a
// reverse lookup.

export const CONTENT_TYPES = ["blog", "guide", "challenge"] as const;
export type ContentType = (typeof CONTENT_TYPES)[number];

export function isContentType(value: unknown): value is ContentType {
  return typeof value === "string" && (CONTENT_TYPES as readonly string[]).includes(value);
}

/** A database `type` value as a ContentType. Anything unknown reads as a blog post. */
export function asContentType(value: unknown): ContentType {
  return isContentType(value) ? value : "blog";
}

export const cmsTags = {
  // Everything. For an emergency flush, never for a normal change.
  all: "cms",
  content: (id: string) => `cms:content:${id}`,
  list: (type: ContentType) => `cms:list:${type}`,
  // Feeds and pages that mix both types.
  listAll: "cms:list:all",
  category: (id: string) => `cms:category:${id}`,
  tag: (id: string) => `cms:tag:${id}`,
  author: (id: string) => `cms:author:${id}`,
  // Names and slugs of categories, tags and authors.
  taxonomy: "cms:taxonomy",
  sitemap: "cms:sitemap",
  // The library of workflows streamers share: its list and every page in it.
  workflows: "cms:workflows",
  // The GitHub releases list behind the Minecraft challenge download buttons.
  challengeReleases: "cms:challenge-releases",
  comments: (contentId: string) => `cms:comments:${contentId}`,
} as const;

const UUID = "[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}";
const CMS_TAG = new RegExp(
  `^cms(?::(?:list:(?:blog|guide|challenge|all)|taxonomy|sitemap|workflows|challenge-releases|(?:content|category|tag|author|comments):${UUID}))?$`,
);

/** The most cache tags one request to the revalidate endpoint can have, and one row in cms_revalidate_queue. */
export const MAX_REFRESH_TAGS = 200;

// The revalidate endpoint refuses anything else, so a leaked secret can't be
// used to flush unrelated caches.
export function isCmsTag(tag: string): boolean {
  return CMS_TAG.test(tag);
}

// What a post looks like on the public site: enough to know which pages show it.
export interface PublicFootprint {
  id: string;
  type: ContentType;
  categoryIds: readonly string[];
  tagIds: readonly string[];
  authorIds: readonly string[];
  // For pathsForChange. A queued refresh from before a field existed doesn't have it.
  slug?: string;
  noindex?: boolean;
}

// The tags to refresh when a post goes from `before` to `after` on the public
// site (null = not public). Both sides count: a post that leaves a category
// must disappear from that category's page, a post that joins one must appear.
export function tagsForChange(before: PublicFootprint | null, after: PublicFootprint | null): string[] {
  if (!before && !after) return [];
  const tags = new Set<string>([cmsTags.listAll, cmsTags.sitemap]);
  for (const side of [before, after]) {
    if (!side) continue;
    tags.add(cmsTags.content(side.id));
    tags.add(cmsTags.list(side.type));
    for (const id of side.categoryIds) tags.add(cmsTags.category(id));
    for (const id of side.tagIds) tags.add(cmsTags.tag(id));
    for (const id of side.authorIds) tags.add(cmsTags.author(id));
  }
  return [...tags];
}

interface DbFootprint {
  id: string;
  type: ContentType;
  category_ids: string[] | null;
  tag_ids: string[] | null;
  author_ids: string[] | null;
  slug?: string;
  noindex?: boolean;
}

/** A footprint as the database functions return it ({ id, type, category_ids, … }), or null. */
export function parseFootprint(value: unknown): PublicFootprint | null {
  if (!value || typeof value !== "object") return null;
  const raw = value as DbFootprint;
  if (typeof raw.id !== "string" || !isContentType(raw.type)) return null;
  return {
    id: raw.id,
    type: raw.type,
    categoryIds: raw.category_ids ?? [],
    tagIds: raw.tag_ids ?? [],
    authorIds: raw.author_ids ?? [],
    ...(typeof raw.slug === "string" ? { slug: raw.slug } : {}),
    ...(typeof raw.noindex === "boolean" ? { noindex: raw.noindex } : {}),
  };
}
