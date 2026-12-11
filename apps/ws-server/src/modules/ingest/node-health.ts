import type { IngestNodeHealth } from "@repo/schemas/ws-server";

// A Rust ingest's node_health frame as its host_system fields, the ones
// ingest-control wrote from the ingest's /health (SWIRL-151, ingest-server
// media-health.ts mediaFields). The node only sends it while healthy, so a
// node that stops writing host_system trips ingest.node_silent.

export interface IngestHealthTotals {
  sessions_refused_full: number;
  lookup_failures: number;
}

const COUNTERS = ["sessions_refused_full", "lookup_failures"] as const;

/**
 * host_system fields for one frame. Counters are written as the increase
 * since `prev`, so the alert rules can sum them over a window. With no
 * `prev` (first frame on this socket) the increase is left out, not 0: the
 * total covers an unknown span. A lower total is a restarted ingest:
 * everything it counted is new, so the new total is the increase.
 */
export function nodeHealthFields(
  msg: IngestNodeHealth,
  prev: IngestHealthTotals | undefined,
): { fields: Record<string, number>; totals: IngestHealthTotals } {
  const fields: Record<string, number> = { ws_broadcast_connected: 1 };
  if (msg.clock_drift_ppm_max != null) fields.ingest_clock_drift_ppm_max = msg.clock_drift_ppm_max;
  if (msg.clock_error_ms_max != null) fields.ingest_clock_error_ms_max = msg.clock_error_ms_max;
  const totals: IngestHealthTotals = {
    sessions_refused_full: msg.sessions_refused_full,
    lookup_failures: msg.lookup_failures,
  };
  if (prev) {
    for (const c of COUNTERS) {
      fields[`ingest_${c}`] = totals[c] >= prev[c] ? totals[c] - prev[c] : totals[c];
    }
  }
  return { fields, totals };
}
