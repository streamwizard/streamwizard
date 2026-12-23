import { contentPath, isValidSlug, type ContentType } from "@repo/cms";
import { isPlaceholderSlug } from "@/lib/cms/draft";

export interface LinkablePost {
  id: string;
  title: string;
  path: string;
  type: ContentType;
  live: boolean;
}

interface PostOption {
  id: string;
  type: ContentType;
  title: string;
  slug: string;
  published: { slug: string } | null;
}

/**
 * The other posts the link search offers, at an address that works: a live
 * post at the one it has on the site, also while its draft has a new slug.
 * Drafts are left out until they have a real slug nobody is live at.
 */
export function linkablePosts(ownId: string, options: readonly PostOption[]): LinkablePost[] {
  const posts = options
    .filter((option) => option.id !== ownId && option.title.trim())
    .filter(({ published, slug }) => published || (isValidSlug(slug) && !isPlaceholderSlug(slug)))
    .map((option) => ({
      id: option.id,
      title: option.title.trim(),
      path: contentPath(option.type, option.published?.slug ?? option.slug),
      type: option.type,
      live: option.published !== null,
    }));
  const livePaths = new Set(posts.filter((post) => post.live).map((post) => post.path));
  return posts.filter((post) => post.live || !livePaths.has(post.path));
}
