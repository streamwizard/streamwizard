import { asScheduleFailureCode, scheduleFailureReason } from "@repo/cms";
import { reportError } from "@repo/sentry";
import type { DueResult } from "@/jobs/cms-scheduler";

/** A row of cms_claim_due_scheduled: the post went live, waits for another try, or is a draft again. */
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

/**
 * The posts that are done for now: live, or given up on with a reason an
 * admin can read. One that gets another try is still scheduled, so nobody
 * needs to hear about it yet.
 */
export function settledPosts(rows: ClaimedPost[]): DueResult[] {
  return rows.flatMap((row): DueResult[] => {
    const { content_id, scheduled_by, ok, result } = row;
    if (ok) return [{ content_id, scheduled_by, ok, result, error: null }];
    if (row.retry_at) {
      console.warn(`[cms-scheduler] ${content_id} didn't publish, next try at ${row.retry_at}: ${row.detail}`);
      return [];
    }
    const code = asScheduleFailureCode(row.error);
    // The others are the post's own: the admin fixes those.
    if (code === "temporary" || code === "unknown") {
      reportError(new Error(row.detail ?? "no detail"), "cms-scheduler.publish-post", { contentId: content_id, code });
    }
    return [{ content_id, scheduled_by, ok, result: null, error: scheduleFailureReason(code) }];
  });
}
