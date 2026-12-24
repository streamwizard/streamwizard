import { supabase } from "@repo/supabase";
import { listOpenIngestSessionIdsForUser } from "@repo/supabase/queries/ingest/user-sessions";
import { AttemptLimiter } from "@/lib/attempt-limiter";
import { reportThrottled } from "@/lib/report-throttled";
import { resetIngestLatencyOnWsServer } from "@/lib/ws-server";

// "Reset delay" on the dashboard: puts the delay of the user's running streams,
// where it grew by itself, back to where the session started. It takes no
// session id. ws-server passes it on to each stream's ingest node, which does
// nothing when the delay is there already.

const RESETS_PER_USER = 10;
const resets = new AttemptLimiter({ windowMs: 60 * 1000 });

/** Tests only. */
export function resetLatencyResetLimits(): void {
  resets.clear();
}

export type ResetLatencyResult =
  /** How many streams' nodes got it, at least one. */
  | { ok: true; reset: number }
  /** no_session: no stream is running. unreachable: none of the nodes got it. */
  | { ok: false; reason: "no_session" | "unreachable" | "failed" }
  | { ok: false; reason: "rate_limited"; retryAfterSeconds: number };

/** POST /api/live/ingest-sessions/reset-latency */
export async function resetLiveLatency(userId: string): Promise<ResetLatencyResult> {
  const wait = resets.take([{ key: `user:${userId}`, limit: RESETS_PER_USER }]);
  if (wait !== null) return { ok: false, reason: "rate_limited", retryAfterSeconds: wait };
  let sessionIds: string[];
  try {
    sessionIds = await listOpenIngestSessionIdsForUser(supabase, userId);
  } catch (err) {
    reportThrottled(err, "live-sessions.reset-latency", { userId });
    return { ok: false, reason: "failed" };
  }
  if (sessionIds.length === 0) return { ok: false, reason: "no_session" };
  const reached = await Promise.all(sessionIds.map((id) => resetIngestLatencyOnWsServer(id)));
  const reset = reached.filter(Boolean).length;
  return reset > 0 ? { ok: true, reset } : { ok: false, reason: "unreachable" };
}
