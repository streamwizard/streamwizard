import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "../../types/supabase";
import { fetchAllPages } from "../../lib/fetch-all-pages";
import { withMetrics } from "../../lib/with-metrics";

/**
 * How posts are read: totals per post that rest-api counts in PostHog once a
 * day. Service-role only. The admin reads them along with the post itself
 * (`stats` in content.ts).
 */

type DBClient = SupabaseClient<Database>;
export type CmsContentStatsInsert = Database["public"]["Tables"]["cms_content_stats"]["Insert"];

/** Every post that is or was on the site: the only ones a visitor can have read. */
export const listCmsPublishedIds = withMetrics("cms_content", "select", async (client: DBClient) => {
  const rows = await fetchAllPages((from, to) =>
    client.from("cms_content").select("id").not("first_published_at", "is", null).order("id").range(from, to),
  );
  return { data: rows.map((row) => row.id), error: null };
});

/** Overwrites the numbers of these posts, all of them or none. */
export const upsertCmsContentStats = withMetrics(
  "cms_content_stats",
  "upsert",
  async (client: DBClient, rows: CmsContentStatsInsert[]) =>
    client.from("cms_content_stats").upsert(rows, { onConflict: "content_id" }),
);
