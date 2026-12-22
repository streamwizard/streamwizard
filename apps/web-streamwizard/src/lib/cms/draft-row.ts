import { CONTENT_TYPES, asContentType } from "@repo/cms";
import { focusPointOf, objectPosition } from "@repo/cms/focus-point";
import type { getCmsPreviewByHash } from "@repo/supabase/queries/cms/preview";
import type { selectCmsAssetsByIds } from "@repo/supabase/queries/cms/assets";
import type { PublicTaxonomy, PublishedRow } from "./published";

// Pure: the row cms_publish would write for a draft, so the preview goes
// through the same code as the live page. Keep it in step with that function
// (its newest version is in supabase/migrations).

type PreviewQuery = NonNullable<Awaited<ReturnType<typeof getCmsPreviewByHash>>["data"]>;
export type DraftRow = NonNullable<PreviewQuery["content"]>;
export type DraftAsset = NonNullable<Awaited<ReturnType<typeof selectCmsAssetsByIds>>["data"]>[number];

export function toPublishedRow(draft: DraftRow, assets: DraftAsset[], now: Date): PublishedRow {
  // The dates the site shows. A post that was never out gets its planned date, else today.
  const publishedAt = draft.first_published_at ?? draft.publish_at ?? now.toISOString();
  return {
    content_id: draft.id,
    type: draft.type,
    slug: draft.slug,
    title: draft.title,
    excerpt: draft.excerpt,
    summary: draft.summary,
    cover: draft.cover_asset_id ? { asset_id: draft.cover_asset_id } : null,
    og_image: draft.og_asset_id ? { asset_id: draft.og_asset_id } : null,
    body: draft.body,
    sections: CONTENT_TYPES[asContentType(draft.type)].hasSections
      ? [...draft.sections].sort((a, b) => a.position - b.position)
      : [],
    assets: Object.fromEntries(
      assets.map(({ id, is_decorative: decorative, ...asset }) => [id, { ...asset, decorative }]),
    ),
    word_count: draft.word_count,
    reading_time_minutes: draft.reading_time_minutes,
    seo_title: draft.seo_title,
    seo_description: draft.seo_description,
    canonical_url: draft.canonical_url,
    noindex: draft.noindex,
    difficulty: draft.difficulty,
    estimated_minutes: draft.estimated_minutes,
    prerequisites: draft.prerequisites,
    challenge: draft.challenge,
    author_ids: byPosition(draft.credits, (credit) => credit.author_id),
    category_ids: draft.categories.map((link) => link.category_id).sort(),
    tag_ids: draft.tags.map((link) => link.tag_id).sort(),
    related_ids: byPosition(draft.related, (link) => link.related_id),
    primary_category_id: draft.primary_category_id,
    is_featured: draft.is_featured,
    pinned_rank: draft.pinned_rank,
    first_published_at: publishedAt,
    content_updated_at: draft.content_updated_at ?? publishedAt,
  };
}

/** The ids in the order the admin gave them, ties by id. */
function byPosition<T extends { position: number }>(links: T[], idOf: (link: T) => string): string[] {
  return [...links].sort((a, b) => a.position - b.position || (idOf(a) < idOf(b) ? -1 : 1)).map(idOf);
}

/**
 * The site's authors, categories and tags, with the draft's own on top: those
 * are read fresh, and the site's copy may be a moment behind on a new one.
 */
export function withDraftTaxonomy(site: PublicTaxonomy, draft: DraftRow): PublicTaxonomy {
  const taxonomy: PublicTaxonomy = {
    authors: { ...site.authors },
    categories: { ...site.categories },
    tags: { ...site.tags },
  };
  for (const { author } of draft.credits) {
    // Shown the way the live page shows one, so the site's copy stays as it is.
    if (author.deleted_at) continue;
    taxonomy.authors[author.id] = {
      id: author.id,
      slug: author.slug,
      name: author.name,
      roleTitle: author.role_title,
      avatarKey: author.avatar?.key ?? null,
      avatarPosition: author.avatar ? objectPosition(focusPointOf(author.avatar)) : undefined,
      // So the byline links to their page here too.
      profile: site.authors[author.id]?.profile ?? { bio: null, links: [] },
    };
  }
  for (const { category } of draft.categories) taxonomy.categories[category.id] = category;
  for (const { tag } of draft.tags) taxonomy.tags[tag.id] = tag;
  return taxonomy;
}
