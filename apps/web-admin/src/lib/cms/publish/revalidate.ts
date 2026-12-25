import { trackCmsEvent } from "@repo/metrics";
import { reportError } from "@repo/sentry";
import { supabaseAdmin } from "@repo/supabase/next/admin";
import { deleteCmsRevalidations, queueCmsRevalidation } from "@repo/supabase/queries/cms/schedule";
import { env } from "@/lib/env";

// Server-only. Tells web-streamwizard which cached pages a change touched
// (POST /api/revalidate there). Best effort: a failed refresh never fails the
// admin's save. It goes into cms_revalidate_queue for the rest-api scheduler
// to retry, and every cached CMS read expires within an hour anyway. The
// database functions that change something on the site put it there
// themselves, before this runs.

const TIMEOUT_MS = 5_000;

export type RevalidateMode = "stale" | "immediate";

export interface RevalidateOptions {
  /** Public pages that changed, for IndexNow (the site pings on production only). */
  indexNow?: string[];
  /** `refresh_id` of the database function: the refresh it queued, deleted here once the site confirms. */
  queuedId?: number | null;
  /** The same, for one request that covers several queued refreshes. */
  queuedIds?: number[];
}

/** True when the site confirmed the refresh, or when there is no site to tell (local dev). */
export async function revalidateCms(
  tags: string[],
  mode: RevalidateMode = "stale",
  options: RevalidateOptions = {},
): Promise<boolean> {
  if (tags.length === 0) return true;
  if (!env.NEXT_PUBLIC_BASE_URL || !env.CMS_REVALIDATE_SECRET) return true;
  const indexNow = options.indexNow ?? [];
  const queuedIds = options.queuedIds ?? (options.queuedId == null ? [] : [options.queuedId]);
  try {
    const response = await fetch(new URL("/api/revalidate", env.NEXT_PUBLIC_BASE_URL), {
      method: "POST",
      headers: { authorization: `Bearer ${env.CMS_REVALIDATE_SECRET}`, "content-type": "application/json" },
      body: JSON.stringify({ tags, mode, ...(indexNow.length ? { indexNow } : {}) }),
      signal: AbortSignal.timeout(TIMEOUT_MS),
      cache: "no-store",
    });
    if (!response.ok) throw new Error(`revalidate answered ${response.status}`);
  } catch (error) {
    if (queuedIds.length === 0) await queueRetry(tags, mode, indexNow, error);
    else warnQueued(error);
    return false;
  }
  if (queuedIds.length > 0) {
    // Left behind, it only costs one refresh too many.
    const { error } = await deleteCmsRevalidations(supabaseAdmin, queuedIds);
    if (error) reportError(error, "cms.revalidate.delete-queued");
  }
  return true;
}

function warnQueued(cause: unknown) {
  console.warn("[cms] revalidate failed, queued for retry:", cause instanceof Error ? cause.message : cause);
}

async function queueRetry(tags: string[], mode: RevalidateMode, indexNow: string[], cause: unknown) {
  const { error } = await queueCmsRevalidation(supabaseAdmin, { tags, mode, indexNowPaths: indexNow });
  // Only worth a Sentry event when it can't even be retried.
  if (!error) return warnQueued(cause);
  trackCmsEvent("refresh_missed");
  reportError(cause, "cms.revalidate", { queueError: error.message });
}
