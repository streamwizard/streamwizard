import type { MetadataRoute } from "next";
import { authorPath, CONTENT_TYPES, contentIndexPath, contentPath } from "@repo/cms";
import { reportError } from "@repo/sentry";
import { authorsWithPage } from "@/lib/cms/author-page";
import { getPublicTaxonomy, listSitemapEntries, type SitemapEntry } from "@/lib/cms/public";
import { PUBLIC_ROUTES, absoluteUrl } from "@/lib/seo/seo";

// Rendered per request: the posts must not be frozen at build time. The post list itself is cached (lib/cms/public.ts), so this is cheap.
export const dynamic = "force-dynamic";

/**
 * The hand-listed public routes, plus the blog, the guides, the Minecraft
 * challenges, every published post and every author who wrote one. A database
 * hiccup drops those for this request rather than the whole sitemap.
 */
export default async function sitemap(): Promise<MetadataRoute.Sitemap> {
  const routes: MetadataRoute.Sitemap = PUBLIC_ROUTES.map((route) => ({
    url: absoluteUrl(route.path),
    lastModified: new Date(route.lastModified),
  }));
  try {
    const [entries, taxonomy] = await Promise.all([listSitemapEntries(), getPublicTaxonomy()]);
    // ISO timestamps sort as strings.
    const newest = (has: (entry: SitemapEntry) => boolean) =>
      entries
        .filter(has)
        .map((entry) => entry.lastModified)
        .sort()
        .at(-1);
    for (const type of CONTENT_TYPES) {
      const lastModified = newest((entry) => entry.type === type);
      routes.push({
        url: absoluteUrl(contentIndexPath(type)),
        ...(lastModified ? { lastModified: new Date(lastModified) } : {}),
      });
    }
    for (const entry of entries) {
      routes.push({
        url: absoluteUrl(contentPath(entry.type, entry.slug)),
        lastModified: new Date(entry.lastModified),
      });
    }
    // An author without a post here has a page that is kept out of search (post-list.ts).
    for (const author of authorsWithPage(taxonomy)) {
      const lastModified = newest((entry) => entry.authorIds.includes(author.id));
      if (lastModified) routes.push({ url: absoluteUrl(authorPath(author.slug)), lastModified: new Date(lastModified) });
    }
  } catch (error) {
    reportError(error, "cms: sitemap");
  }
  return routes;
}
