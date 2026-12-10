import { env } from "@/env";

// The latency budget of StreamWizard Live sessions (SWIRL-133, SWIRL-374).
// The session owns it: the phone may ask for one in POST /api/live/sessions
// (latency_ms, 800..10000 ms), the session row stores the chosen value, and
// the create answer and the ingest node lookup both state the stored one,
// so the two ends can't differ.
//
// A phone that asks for nothing (apps before SWIRL-374) gets LIVE_LATENCY_MS.
// A request above LIVE_MAX_LATENCY_MS is capped to it, not refused: ingest
// builds before SWIRL-374 refuse a session over 5000 ms (§4.10), and the
// streamer should still go live. The answer's latency_ms tells the phone.
//
// Auto-grow delay (SWIRL-393, §4.5): a phone opts in by also sending
// latency_max_ms, the ceiling the ingest may grow the delay to. It is capped
// to LIVE_MAX_LATENCY_MS too, and granted only when that leaves room above
// latency_ms; else the session gets none (auto-grow off). The row stores the
// grant, and the create answer and the node lookup state latency_max_ms only
// when there is one, so latency_ms <= latency_max_ms <= 10000 always holds.

/** The budget a new session gets for what the phone asked (ms). */
export function chooseLatencyMs(requested: number | undefined): number {
  return Math.min(requested ?? env.LIVE_LATENCY_MS, env.LIVE_MAX_LATENCY_MS);
}

/** The auto-grow ceiling a new session gets (ms), or null: nothing above latencyMs to grant. */
export function chooseLatencyMaxMs(requestedMax: number | undefined, latencyMs: number): number | null {
  if (requestedMax === undefined) return null;
  const granted = Math.min(requestedMax, env.LIVE_MAX_LATENCY_MS);
  return granted > latencyMs ? granted : null;
}

/** latency_ms for a session answer: the row's value, or LIVE_LATENCY_MS for rows from before the column. */
export function sessionLatencyMs(stored: number | null): number {
  return stored ?? env.LIVE_LATENCY_MS;
}
