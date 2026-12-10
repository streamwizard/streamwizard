import { reportError } from "@repo/sentry";
import { supabase } from "@repo/supabase";
import { listOpenIngestSessionIdsForUser } from "@repo/supabase/queries/ingest/ingest";
import { AttemptLimiter } from "@/lib/attempt-limiter";
import { resetIngestLatencyOnWsServer } from "@/lib/ws-server";

// "Reset delay" on the dashboard (SWIRL-426): resets the auto-grown playout
// delay of the caller's running streams. It takes no session id, only the
// caller's own open ingest sessions, so nobody can reset another user's
// stream. ws-server sends reset_latency to each session's node; the node
// no-ops when auto-grow is off or the delay is already at its start.

/** 10 a minute per user: a person clicking, never a loop. */
const RESET_WINDOW_MS = 60 * 1000;
const RESETS_PER_USER = 10;
const resets = new AttemptLimiter({ windowMs: RESET_WINDOW_MS });

/** Tests only. */
export function resetLatencyResetLimits(): void {
  resets.clear();
}

export type ResetLatencyResult =
  | { ok: true; reset: number }
  | { ok: false; reason: "rate_limited"; retryAfterSeconds: number }
  /** No open ingest session. */
  | { ok: false; reason: "no_session" }
  /** Open sessions, but none of their nodes got the reset. */
  | { ok: false; reason: "unreachable" }
  | { ok: false; reason: "failed" };

/** POST /api/live/ingest-sessions/reset-latency */
export async function resetLiveLatency(userId: string): Promise<ResetLatencyResult> {
  const wait = resets.take([{ key: `user:${userId}`, limit: RESETS_PER_USER }]);
  if (wait !== null) return { ok: false, reason: "rate_limited", retryAfterSeconds: wait };

  const { data, error } = await listOpenIngestSessionIdsForUser(supabase, userId);
  if (error) {
    reportError(new Error(`list open ingest sessions failed (${error.code})`), "live-sessions.reset-latency", { user_id: userId });
    return { ok: false, reason: "failed" };
  }
  if (!data?.length) return { ok: false, reason: "no_session" };

  const sent = await Promise.all(data.map((row) => resetIngestLatencyOnWsServer(row.id)));
  const reset = sent.filter(Boolean).length;
  return reset > 0 ? { ok: true, reset } : { ok: false, reason: "unreachable" };
}
