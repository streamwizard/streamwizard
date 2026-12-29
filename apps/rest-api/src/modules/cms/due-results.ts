import { asScheduleFailureCode, scheduleFailureReason, type ScheduleFailureCode } from "@repo/cms";
import { reportError } from "@repo/sentry";
import type { DueResult } from "@/modules/cms/scheduler";

/** A row of cms_finish_scheduled: the post went live, waits for another try, or didn't make it. */
export interface ClaimedPost {
  content_id: string;
  scheduled_by: string | null;
  ok: boolean;
  result: unknown;
  /** A code (see scheduleFailureReason), null when it went live. */
  error: string | null;
  /** The database's own words. For our reports, never for a person's screen. */
  detail: string | null;
  /** When the database lets it be tried again; null when it won't be. */
  retry_at: string | null;
}

/** The codes that are our problem. The others are the post's own: the admin fixes those. */
const OURS: readonly ScheduleFailureCode[] = ["temporary", "too_new", "unknown"];

/**
 * A post that is done for now: live, or given up on with a reason an admin can
 * read. Null for one that gets another try: it is still scheduled, so nobody
 * needs to hear about it yet.
 */
export function settledPost(row: ClaimedPost, problems: readonly string[] = []): DueResult | null {
  const { content_id, scheduled_by, ok, result } = row;
  if (ok) return { content_id, scheduled_by, ok, result, error: null };
  if (row.retry_at) {
    console.warn(`[cms-scheduler] ${content_id} didn't publish, next try at ${row.retry_at}: ${row.detail}`);
    return null;
  }
  const code = asScheduleFailureCode(row.error);
  if (OURS.includes(code)) {
    reportError(new Error(row.detail ?? "no detail"), "cms-scheduler.publish-post", { contentId: content_id, code });
  }
  return { content_id, scheduled_by, ok, result: null, error: scheduleFailureReason(code, problems) };
}
