import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "../../types/supabase";
import { fetchAllPages } from "../../lib/fetch-all-pages";
import { withMetrics } from "../../lib/with-metrics";
import type { CmsContentType } from "./content";

/**
 * The public site's reads: published posts and guides (cms_content_published,
 * the copy cms_publish writes), their old slugs, and the authors, categories
 * and tags they point at. Everything here but listDeletedCmsBylines works with
 * the anon client, so the site can call it inside unstable_cache (no cookies there).
 */

type DBClient = SupabaseClient<Database>;

/** Everything a detail page renders. Not `search`: the tsvector is for queries only. */
const DETAIL_COLUMNS =
  "content_id, type, slug, title, excerpt, summary, cover, og_image, body, sections, toc, assets, word_count, reading_time_minutes, seo_title, seo_description, canonical_url, noindex, difficulty, estimated_minutes, prerequisites, challenge, author_ids, category_ids, tag_ids, related_ids, primary_category_id, is_featured, pinned_rank, comments_enabled, first_published_at, content_updated_at";

/** Enough for a card and the index filters: no body. `assets` carries the cover's key and size. */
const CARD_COLUMNS =
  "content_id, type, slug, title, excerpt, cover, assets, reading_time_minutes, difficulty, estimated_minutes, prerequisites, challenge, author_ids, category_ids, tag_ids, primary_category_id, is_featured, pinned_rank, first_published_at, content_updated_at";

/** A card on the page of an author or a category, plus what decides whether search engines may list that page. */
const LISTED_COLUMNS = `${CARD_COLUMNS}, noindex, canonical_url` as const;

export const getPublishedCmsContent = withMetrics(
  "cms_content_published",
  "select",
  async (client: DBClient, type: CmsContentType, slug: string) =>
    client.from("cms_content_published").select(DETAIL_COLUMNS).eq("type", type).eq("slug", slug).maybeSingle(),
);

/** Where an old slug points now: the post's current slug, or null. */
export const getCmsSlugRedirect = withMetrics(
  "cms_slug_redirects",
  "select",
  async (
    client: DBClient,
    type: CmsContentType,
    slug: string,
  ): Promise<{ data: { type: string; slug: string } | null; error: Error | null }> => {
    const redirect = await client
      .from("cms_slug_redirects")
      .select("content_id")
      .eq("type", type)
      .eq("old_slug", slug)
      .maybeSingle();
    if (redirect.error || !redirect.data) return { data: null, error: redirect.error };
    const current = await client
      .from("cms_content_published")
      .select("type, slug")
      .eq("content_id", redirect.data.content_id)
      .maybeSingle();
    return { data: current.data, error: current.error };
  },
);

const listPublishedCmsContentPage = withMetrics(
  "cms_content_published",
  "select",
  async (client: DBClient, type: CmsContentType, from: number, to: number) =>
    client
      .from("cms_content_published")
      .select(CARD_COLUMNS)
      .eq("type", type)
      .order("pinned_rank", { ascending: true, nullsFirst: false })
      .order("first_published_at", { ascending: false })
      .order("content_id")
      .range(from, to),
);

/** One type's whole index: pinned first (by rank), then newest. Throws on a failed read. */
export function listPublishedCmsContent(client: DBClient, type: CmsContentType) {
  return fetchAllPages((from, to) => listPublishedCmsContentPage(client, type, from, to));
}

/** The columns that say whose page a post is on. */
export type CmsListColumn = "author_ids" | "category_ids";

const listPublishedCmsContentWithPage = withMetrics(
  "cms_content_published",
  "select",
  async (client: DBClient, column: CmsListColumn, id: string, from: number, to: number) =>
    client
      .from("cms_content_published")
      .select(LISTED_COLUMNS)
      .contains(column, [id])
      .order("first_published_at", { ascending: false })
      .order("content_id")
      .range(from, to),
);

/** Everything by an author or in a category, any type, newest first. Throws on a failed read. */
export function listPublishedCmsContentWith(client: DBClient, column: CmsListColumn, id: string) {
  return fetchAllPages((from, to) => listPublishedCmsContentWithPage(client, column, id, from, to));
}

/** Cards for a known set of posts (related posts). Order is the caller's. */
export const listPublishedCmsContentByIds = withMetrics(
  "cms_content_published",
  "select",
  async (client: DBClient, ids: string[]) =>
    client.from("cms_content_published").select(CARD_COLUMNS).in("content_id", ids),
);

/** Where these posts live on the site, for the links to them. One that isn't live is left out. */
export const listPublishedCmsAddresses = withMetrics(
  "cms_content_published",
  "select",
  async (client: DBClient, ids: string[]) =>
    client.from("cms_content_published").select("content_id, type, slug").in("content_id", ids),
);

/** Every published URL, who wrote it and what it is about, for the sitemap. */
export const listPublishedCmsSitemap = withMetrics("cms_content_published", "select", async (client: DBClient) =>
  client
    .from("cms_content_published")
    .select("type, slug, noindex, canonical_url, author_ids, category_ids, content_updated_at")
    .order("first_published_at", { ascending: false })
    .limit(5000),
);

/**
 * Live authors with their avatar and old slugs. anon has column grants on cms_authors, so
 * the columns are named (select=* is refused).
 */
export const listPublicCmsAuthors = withMetrics("cms_authors", "select", async (client: DBClient) =>
  client
    .from("cms_authors")
    .select("id, slug, name, role_title, bio, social_links, avatar:cms_assets(key, width, height, focus_x, focus_y), old:cms_page_redirects(old_slug)")
    .is("deleted_at", null)
    .order("name"),
);

/**
 * Deleted authors, only what a byline shows: posts keep the credit, the rest
 * of the profile went with the author. RLS hides them from anon, so this one
 * takes the service-role client. Never list these as authors.
 */
export const listDeletedCmsBylines = withMetrics("cms_authors", "select", async (client: DBClient) =>
  client
    .from("cms_authors")
    .select("id, slug, name, role_title, avatar:cms_assets(key, focus_x, focus_y)")
    .not("deleted_at", "is", null),
);

export const listPublicCmsCategories = withMetrics("cms_categories", "select", async (client: DBClient) =>
  client.from("cms_categories").select("id, slug, name, description, old:cms_page_redirects(old_slug)").order("position").order("name"),
);

export const listPublicCmsTags = withMetrics("cms_tags", "select", async (client: DBClient) =>
  client.from("cms_tags").select("id, slug, name").order("name"),
);
