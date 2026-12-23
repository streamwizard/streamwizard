// Pure: whose page an address of an author or a category is.

interface WithAddress {
  slug: string;
  oldSlugs?: string[];
}

/**
 * The one who has the slug now, or else the one who had it before. Compare
 * `slug` to see which: an old address redirects to it.
 */
export function atAddress<T extends WithAddress>(pages: T[], slug: string): T | null {
  return pages.find((page) => page.slug === slug) ?? pages.find((page) => page.oldSlugs?.includes(slug)) ?? null;
}
