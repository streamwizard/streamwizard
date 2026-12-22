import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "../../types/supabase";
import { withMetrics } from "../../lib/with-metrics";

/**
 * CMS categories and tags. Writes are service-role only; anon reads both.
 *
 * Every write takes the cache tags it makes stale and queues their refresh in
 * the same transaction. The id of that row comes back as refresh_id (a delete
 * returns only that), null when nothing changed.
 */

type DBClient = SupabaseClient<Database>;
export type CmsCategory = Database["public"]["Tables"]["cms_categories"]["Row"];
export type CmsTag = Database["public"]["Tables"]["cms_tags"]["Row"];

export interface CmsCategoryInput {
  slug: string;
  name: string;
  description: string | null;
  position: number;
}

export interface CmsTagInput {
  slug: string;
  name: string;
}

/** Every category with how many posts (any status, trash included) use it. */
export const listCmsCategories = withMetrics("cms_categories", "select", async (client: DBClient) =>
  client
    .from("cms_categories")
    .select("id, slug, name, description, position, created_at, updated_at, cms_content_categories(count)")
    .order("position")
    .order("name"),
);

/** Saves a category, a new one when `id` is null. Returns { id, refresh_id }. */
export const saveCmsCategory = withMetrics(
  "cms_categories",
  "update",
  async (client: DBClient, id: string | null, input: CmsCategoryInput, cacheTags: string[]) =>
    client.rpc("cms_save_category", {
      p_id: id ?? undefined,
      p_slug: input.slug,
      p_name: input.name,
      p_description: input.description ?? undefined,
      p_position: input.position,
      p_cache_tags: cacheTags,
    }),
);

export const deleteCmsCategory = withMetrics(
  "cms_categories",
  "delete",
  async (client: DBClient, id: string, cacheTags: string[]) =>
    client.rpc("cms_delete_category", { p_id: id, p_cache_tags: cacheTags }),
);

/** Tags with their usage count, alphabetical. */
export const listCmsTags = withMetrics("cms_tags", "select", async (client: DBClient, search?: string) => {
  let query = client
    .from("cms_tags")
    .select("id, slug, name, created_at, updated_at, cms_content_tags(count)")
    .order("name");
  const term = search?.replace(/[%_,()]/g, " ").trim();
  if (term) query = query.or(`name.ilike.%${term}%,slug.ilike.%${term}%`);
  return query;
});

/** Saves a tag, a new one when `id` is null. Returns { id, refresh_id }. */
export const saveCmsTag = withMetrics(
  "cms_tags",
  "update",
  async (client: DBClient, id: string | null, input: CmsTagInput, cacheTags: string[]) =>
    client.rpc("cms_save_tag", {
      p_id: id ?? undefined,
      p_slug: input.slug,
      p_name: input.name,
      p_cache_tags: cacheTags,
    }),
);

export const deleteCmsTag = withMetrics(
  "cms_tags",
  "delete",
  async (client: DBClient, id: string, cacheTags: string[]) =>
    client.rpc("cms_delete_tag", { p_id: id, p_cache_tags: cacheTags }),
);

/**
 * Folds one tag into another on every post, live copies included, and deletes
 * it. Returns [{ before, after, refresh_id }]: `cacheTags` first, without
 * footprints, then every live post that changed.
 */
export const mergeCmsTags = withMetrics(
  "cms_tags",
  "delete",
  async (client: DBClient, sourceId: string, targetId: string, cacheTags: string[]) =>
    client.rpc("cms_merge_tags", { p_source_id: sourceId, p_target_id: targetId, p_cache_tags: cacheTags }),
);
