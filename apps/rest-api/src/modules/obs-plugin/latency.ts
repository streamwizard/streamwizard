import { env } from "@/env";

// The latency budget of OBS plugin sessions. The session owns it, as for
// phone sessions (live-sessions/latency.ts): the plugin takes latency_ms from
// POST /api/obs-plugin/sessions and the ingest node from its lookup, so the
// two ends can't differ. Both answers read it here, from
// LIVE_PLUGIN_LATENCY_MS. No column: it changes only with a restart.

/** latency_ms for a plugin session answer, in milliseconds (100..2000). */
export function pluginSessionLatencyMs(): number {
  return env.LIVE_PLUGIN_LATENCY_MS;
}
