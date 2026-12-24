import { env } from "@/env";

// The delay of a phone's live session. The session row keeps what was chosen
// here, and the phone and the ingest node both get that stored value, so they
// always agree.
//
// More than LIVE_MAX_LATENCY_MS is lowered to it instead of refused: the
// streamer goes live, and the answer tells the phone which delay it got.

/** The delay for a new session, in ms. LIVE_LATENCY_MS when the phone asks for none. */
export function chooseLatencyMs(requested: number | undefined): number {
  return Math.min(requested ?? env.LIVE_LATENCY_MS, env.LIVE_MAX_LATENCY_MS);
}

/**
 * How far the delay may grow by itself, in ms. null: it doesn't, because the
 * phone didn't ask for it or the highest allowed isn't above `latencyMs`.
 */
export function chooseLatencyMaxMs(requestedMax: number | undefined, latencyMs: number): number | null {
  if (requestedMax === undefined) return null;
  const max = Math.min(requestedMax, env.LIVE_MAX_LATENCY_MS);
  return max > latencyMs ? max : null;
}

/** The delay to state for a stored session. LIVE_LATENCY_MS for a row without one. */
export function sessionLatencyMs(stored: number | null): number {
  return stored ?? env.LIVE_LATENCY_MS;
}
