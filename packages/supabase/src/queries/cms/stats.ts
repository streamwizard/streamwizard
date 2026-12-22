import type { SupabaseClient } from "@supabase/supabase-js";
import type { PlatformEventPayloads } from "@repo/types/platform-events";
import type { Database, Json } from "../../types/supabase";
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

/** Live posts somebody opened in the last 30 days, last updated before `updatedBefore`. A small fix doesn't count as an update. */
export const listCmsOldPosts = withMetrics("cms_content", "select", async (client: DBClient, updatedBefore: string) => {
  const rows = await fetchAllPages((from, to) =>
    client
      .from("cms_content")
      .select(
        "id, live:cms_content_published!inner(type, slug, title, content_updated_at), stats:cms_content_stats!inner(views)",
      )
      .lt("live.content_updated_at", updatedBefore)
      .gt("stats.views", 0)
      .order("id")
      .range(from, to),
  );
  return { data: rows, error: null };
});

/** Queues the message about old posts for the log channel. False when this month already had one. */
export const reportCmsOldPosts = withMetrics(
  "cms_old_posts_reports",
  "insert",
  async (client: DBClient, payload: PlatformEventPayloads["content.outdated"]) =>
    client.rpc("cms_report_old_posts", { p_payload: payload as unknown as Json }),
);
