import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "../../types/supabase";
import { withMetrics } from "../../lib/with-metrics";

/**
 * Scheduled publishing and the cache-refresh retry queue. Service-role only:
 * web-admin schedules and queues failed refreshes, the rest-api scheduler
 * checks and publishes due posts and works the queue. The database functions that change
 * something on the site queue their own refresh; its id is refresh_id in what
 * they return, and whoever got the site to refresh deletes it.
 */

type DBClient = SupabaseClient<Database>;
export type CmsRevalidation = Database["public"]["Tables"]["cms_revalidate_queue"]["Row"];

/** Schedule a draft, or move a scheduled post to a new time. Returns { lock_version, publish_at }. */
export const scheduleCmsContent = withMetrics(
  "cms_content",
  "update",
  async (client: DBClient, contentId: string, actorId: string, expectedLockVersion: number, publishAt: string) =>
    client.rpc("cms_schedule", {
      p_content_id: contentId,
      p_actor: actorId,
      p_expected_lock_version: expectedLockVersion,
      p_publish_at: publishAt,
    }),
);

/** Back to a draft. Returns { lock_version }. */
export const unscheduleCmsContent = withMetrics(
  "cms_content",
  "update",
  async (client: DBClient, contentId: string, actorId: string, expectedLockVersion: number) =>
    client.rpc("cms_unschedule", {
      p_content_id: contentId,
      p_actor: actorId,
      p_expected_lock_version: expectedLockVersion,
    }),
);

/** The last time this post's schedule didn't work, if it ever happened. */
export const getCmsScheduleFailure = withMetrics(
  "cms_schedule_failures",
  "select",
  async (client: DBClient, contentId: string) =>
    client.from("cms_schedule_failures").select("publish_at, retry_at, problems").eq("content_id", contentId).maybeSingle(),
);

/** The admin has seen it: the post is a plain draft from here on. */
export const dismissCmsScheduleFailure = withMetrics(
  "cms_content",
  "update",
  async (client: DBClient, contentId: string) =>
    client.from("cms_content").update({ schedule_error: null }).eq("id", contentId).not("schedule_error", "is", null),
);

/** The scheduled posts whose time has come, oldest first, with the version each is at. */
export const listDueCmsScheduled = withMetrics("cms_content", "select", async (client: DBClient, limit: number) =>
  client.rpc("cms_due_scheduled", { p_limit: limit }),
);

/**
 * Publishes the version of a due post that was checked, or records why it
 * doesn't go live. One row: ok with the result, or a failure code, the
 * database's own words and the next try if any. No row when that version isn't
 * there to finish any more.
 */
export const finishCmsScheduled = withMetrics(
  "cms_content",
  "update",
  async (
    client: DBClient,
    input: { contentId: string; lockVersion: number; outcome: string; problems: string[] },
  ) =>
    client.rpc("cms_finish_scheduled", {
      p_content_id: input.contentId,
      p_lock_version: input.lockVersion,
      p_outcome: input.outcome,
      p_problems: input.problems,
    }),
);

export interface QueueCmsRevalidationInput {
  tags: string[];
  mode: "stale" | "immediate";
  indexNowPaths?: string[];
}

/** A refresh the site didn't confirm, for the scheduler to retry. */
export const queueCmsRevalidation = withMetrics(
  "cms_revalidate_queue",
  "insert",
  async (client: DBClient, input: QueueCmsRevalidationInput) =>
    client
      .from("cms_revalidate_queue")
      .insert({ tags: input.tags, mode: input.mode, index_now_paths: input.indexNowPaths ?? [] }),
);

/** Up to `limit` due retries, leased for `leaseSeconds`. */
export const claimCmsRevalidations = withMetrics(
  "cms_revalidate_queue",
  "update",
  async (client: DBClient, limit: number, leaseSeconds: number) =>
    client.rpc("cms_claim_revalidations", { p_limit: limit, p_lease_seconds: leaseSeconds }),
);

export const deleteCmsRevalidation = withMetrics(
  "cms_revalidate_queue",
  "delete",
  async (client: DBClient, id: number) => client.from("cms_revalidate_queue").delete().eq("id", id),
);

/** For one request that covered several of them. */
export const deleteCmsRevalidations = withMetrics(
  "cms_revalidate_queue",
  "delete",
  async (client: DBClient, ids: number[]) => client.from("cms_revalidate_queue").delete().in("id", ids),
);

export const retryCmsRevalidationAt = withMetrics(
  "cms_revalidate_queue",
  "update",
  async (client: DBClient, id: number, nextAttemptAt: string, lastError: string) =>
    client.from("cms_revalidate_queue").update({ next_attempt_at: nextAttemptAt, last_error: lastError }).eq("id", id),
);
