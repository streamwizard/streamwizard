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

/** Far more than anyone plans in one period, and below PostgREST's own cut-off. */
const SCHEDULE_LIMIT = 500;

interface CmsPlannedUpdateRow {
  id: string;
  type: string;
  publish_at: string;
  version: { id: string; title: string };
}

/**
 * Schedule a draft, or move a scheduled post to a new time. For a live post it
 * stores the draft as it is now as the one planned update, in the place of an
 * earlier one. Returns { lock_version, publish_at, revision_id }.
 */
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

/** Another time for a planned update, with the version it has. Returns { lock_version, publish_at }. */
export const moveCmsPlannedUpdate = withMetrics(
  "cms_content",
  "update",
  async (client: DBClient, contentId: string, actorId: string, expectedLockVersion: number, publishAt: string) =>
    client.rpc("cms_move_planned_update", {
      p_content_id: contentId,
      p_actor: actorId,
      p_expected_lock_version: expectedLockVersion,
      p_publish_at: publishAt,
    }),
);

/**
 * The planned updates to live posts, soonest first: the post's id and type,
 * when the update goes live, and the title it will have by then. `from` is
 * inclusive, `to` isn't. Scheduled first publishes aren't in it: those are the
 * posts with status 'scheduled'.
 */
export const listCmsPlannedUpdates = withMetrics(
  "cms_content",
  "select",
  async (client: DBClient, range: { from?: string; to?: string } = {}) => {
    let query = client
      .from("cms_content")
      .select("id, type, publish_at, version:cms_revisions!cms_content_planned_revision_id_fkey!inner(id, title:snapshot->>title)")
      .is("deleted_at", null);
    if (range.from) query = query.gte("publish_at", range.from);
    if (range.to) query = query.lt("publish_at", range.to);
    const { data, ...rest } = await query
      .order("publish_at")
      .order("id")
      .overrideTypes<CmsPlannedUpdateRow[], { merge: false }>();
    return {
      ...rest,
      data: (data ?? []).map(({ version, ...post }) => ({ ...post, title: version.title, revision_id: version.id })),
    };
  },
);

/**
 * The posts that go live for the first time between these moments, soonest
 * first. `from` is inclusive, `to` isn't. A late one is still in it: it keeps
 * its time until it goes live.
 */
export const listCmsScheduledPosts = withMetrics(
  "cms_content",
  "select",
  async (client: DBClient, { from, to }: { from: string; to: string }) =>
    client
      .from("cms_content")
      .select("id, type, title, publish_at")
      .eq("status", "scheduled")
      .is("deleted_at", null)
      .gte("publish_at", from)
      .lt("publish_at", to)
      .order("publish_at")
      .order("id")
      .limit(SCHEDULE_LIMIT),
);

/**
 * The posts whose schedule failed and nobody dealt with yet, and the scheduled
 * posts and planned updates that should have been live before `lateBefore`.
 * The ones that waited longest come first.
 */
export const listCmsScheduleProblems = withMetrics(
  "cms_content",
  "select",
  async (client: DBClient, lateBefore: string) =>
    client
      .from("cms_content")
      .select(
        "id, type, title, status, publish_at, planned_revision_id, schedule_error, failure:cms_schedule_failures(publish_at, retry_at, problems)",
      )
      .is("deleted_at", null)
      .or(
        `schedule_error.not.is.null,and(publish_at.lt."${lateBefore}",or(status.eq.scheduled,planned_revision_id.not.is.null))`,
      )
      .order("publish_at", { nullsFirst: false })
      .order("id")
      .limit(SCHEDULE_LIMIT),
);

/** What a live post is called on the site, and where. */
export const getCmsLiveSummary = withMetrics("cms_content_published", "select", async (client: DBClient, id: string) =>
  client.from("cms_content_published").select("type, title, slug").eq("content_id", id).maybeSingle(),
);

/** Back to a draft, or for a live post: no planned update any more. Returns { lock_version }. */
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

/** The admin has seen it: nothing about the schedule is reported from here on. */
export const dismissCmsScheduleFailure = withMetrics(
  "cms_content",
  "update",
  async (client: DBClient, contentId: string) =>
    client.from("cms_content").update({ schedule_error: null }).eq("id", contentId).not("schedule_error", "is", null),
);

/** The scheduled posts and planned updates whose time has come, oldest first. An update has a revision_id, and is that version. */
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
    input: { contentId: string; lockVersion: number; revisionId: string | null; outcome: string; problems: string[] },
  ) =>
    client.rpc("cms_finish_scheduled", {
      p_content_id: input.contentId,
      p_lock_version: input.lockVersion,
      p_outcome: input.outcome,
      p_problems: input.problems,
      p_revision_id: input.revisionId ?? undefined,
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
