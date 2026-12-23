import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "../../types/supabase";
import { withMetrics } from "../../lib/with-metrics";

/** Drafts for the publish checks, many at once. Service-role client only. */

type DBClient = SupabaseClient<Database>;

/**
 * The drafts that may be ready to publish, last edited first, and in `count`
 * how many there are. Drafts without a title, an excerpt, a cover or an author
 * aren't in it: the publish checks refuse those, whatever is in the text.
 */
export const listCmsDraftCandidates = withMetrics("cms_content", "select", async (client: DBClient, limit: number) =>
  client
    .from("cms_content")
    .select("id, type, title, updated_at, draft_saved_at, review_state, reviewed_at, author:cms_content_authors!inner(author_id)", {
      count: "exact",
    })
    .eq("status", "draft")
    .is("deleted_at", null)
    .neq("title", "")
    .neq("excerpt", "")
    .not("cover_asset_id", "is", null)
    .order("updated_at", { ascending: false })
    .order("id")
    .limit(limit),
);

/** What the publish checks read of these posts. Without the columns that repeat the text for the search. */
export const listCmsDraftsToCheck = withMetrics("cms_content", "select", async (client: DBClient, ids: string[]) =>
  client
    .from("cms_content")
    .select(
      "id, type, updated_at, title, slug, excerpt, summary, cover_asset_id, body, seo_title, seo_description, og_asset_id, canonical_url, noindex, primary_category_id, is_featured, pinned_rank, comments_enabled, difficulty, estimated_minutes, prerequisites, sections:cms_guide_sections(id, position, title, anchor, body), credits:cms_content_authors(author_id, position), categories:cms_content_categories(category_id), tags:cms_content_tags(tag_id), related:cms_related_content!cms_related_content_content_id_fkey(related_id, position)",
    )
    .in("id", ids),
);
