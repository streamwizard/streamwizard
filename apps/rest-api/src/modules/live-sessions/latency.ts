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

/** The budget a new session gets for what the phone asked (ms). */
export function chooseLatencyMs(requested: number | undefined): number {
  return Math.min(requested ?? env.LIVE_LATENCY_MS, env.LIVE_MAX_LATENCY_MS);
}

/** latency_ms for a session answer: the row's value, or LIVE_LATENCY_MS for rows from before the column. */
export function sessionLatencyMs(stored: number | null): number {
  return stored ?? env.LIVE_LATENCY_MS;
}
