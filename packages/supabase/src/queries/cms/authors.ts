import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database, Json } from "../../types/supabase";
import { withMetrics } from "../../lib/with-metrics";

/**
 * CMS authors. Service-role client only for writes; anon reads live authors
 * without user_id. Authors are soft-deleted (deleted_at) so posts that credit
 * them keep resolving. Writes queue a refresh of the cache tags they are given,
 * in the same transaction; refresh_id is null when nothing changed.
 */

type DBClient = SupabaseClient<Database>;
export type CmsAuthor = Database["public"]["Tables"]["cms_authors"]["Row"];

const AUTHOR_COLUMNS =
  "id, user_id, slug, name, role_title, bio, avatar_asset_id, social_links, created_at, updated_at, deleted_at, avatar:cms_assets(id, key, alt, focus_x, focus_y), cms_content_authors(count)";

export interface CmsAuthorInput {
  slug: string;
  name: string;
  role_title: string | null;
  bio: string | null;
  avatar_asset_id: string | null;
  social_links: Json;
  user_id: string | null;
}

export const listCmsAuthors = withMetrics("cms_authors", "select", async (client: DBClient, includeDeleted = false) => {
  let query = client.from("cms_authors").select(AUTHOR_COLUMNS).order("name");
  if (!includeDeleted) query = query.is("deleted_at", null);
  return query;
});

export const getCmsAuthor = withMetrics("cms_authors", "select", async (client: DBClient, id: string) =>
  client.from("cms_authors").select(AUTHOR_COLUMNS).eq("id", id).maybeSingle(),
);

/** Saves an author, a new one when `id` is null. Returns { id, refresh_id }. */
export const saveCmsAuthor = withMetrics(
  "cms_authors",
  "update",
  async (client: DBClient, id: string | null, input: CmsAuthorInput, cacheTags: string[]) =>
    client.rpc("cms_save_author", {
      p_id: id ?? undefined,
      p_slug: input.slug,
      p_name: input.name,
      p_role_title: input.role_title ?? undefined,
      p_bio: input.bio ?? undefined,
      p_avatar_asset_id: input.avatar_asset_id ?? undefined,
      p_social_links: input.social_links,
      p_user_id: input.user_id ?? undefined,
      p_cache_tags: cacheTags,
    }),
);

/** Deleted authors keep their credits; their slug frees up for someone else. Returns the refresh_id. */
export const setCmsAuthorDeleted = withMetrics(
  "cms_authors",
  "update",
  async (client: DBClient, id: string, deleted: boolean, cacheTags: string[]) =>
    client.rpc("cms_set_author_deleted", { p_id: id, p_deleted: deleted, p_cache_tags: cacheTags }),
);
