import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "../../types/supabase";
import { withMetrics } from "../../lib/with-metrics";

/** CMS categories and tags. Writes are service-role only; anon reads both. */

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

export const insertCmsCategory = withMetrics(
  "cms_categories",
  "insert",
  async (client: DBClient, input: CmsCategoryInput) =>
    client.from("cms_categories").insert(input).select("id").single(),
);

export const updateCmsCategory = withMetrics(
  "cms_categories",
  "update",
  async (client: DBClient, id: string, input: CmsCategoryInput) =>
    client.from("cms_categories").update(input).eq("id", id).select("id").maybeSingle(),
);

export const deleteCmsCategory = withMetrics("cms_categories", "delete", async (client: DBClient, id: string) =>
  client.from("cms_categories").delete().eq("id", id),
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

export const insertCmsTag = withMetrics("cms_tags", "insert", async (client: DBClient, input: CmsTagInput) =>
  client.from("cms_tags").insert(input).select("id").single(),
);

export const updateCmsTag = withMetrics(
  "cms_tags",
  "update",
  async (client: DBClient, id: string, input: CmsTagInput) =>
    client.from("cms_tags").update(input).eq("id", id).select("id").maybeSingle(),
);

export const deleteCmsTag = withMetrics("cms_tags", "delete", async (client: DBClient, id: string) =>
  client.from("cms_tags").delete().eq("id", id),
);

/**
 * Folds one tag into another on every post, live copies included, and deletes
 * it. Returns [{ before, after }], the footprints of the live posts that
 * changed.
 */
export const mergeCmsTags = withMetrics(
  "cms_tags",
  "delete",
  async (client: DBClient, sourceId: string, targetId: string) =>
    client.rpc("cms_merge_tags", { p_source_id: sourceId, p_target_id: targetId }),
);
