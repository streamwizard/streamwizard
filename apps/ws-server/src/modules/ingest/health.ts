import type { IngestNodeHealth } from "@repo/schemas/ws-server";
import type { IngestNodeHealthPoint } from "@repo/metrics";

type Totals = Pick<IngestNodeHealth, "sessions_refused_full" | "lookup_failures">;

// The totals in each node's previous frame.
const previous = new Map<string, Totals>();

/**
 * The totals a node sends (since its ingest started) as what was added since
 * its previous frame. A lower total means the ingest restarted. The first
 * frame this process sees has nothing to compare with and adds nothing.
 */
export function nodeHealthIncrease(nodeId: string, frame: IngestNodeHealth): IngestNodeHealthPoint {
  const before = previous.get(nodeId) ?? frame;
  previous.set(nodeId, { sessions_refused_full: frame.sessions_refused_full, lookup_failures: frame.lookup_failures });
  const added = (key: keyof Totals) => (frame[key] < before[key] ? frame[key] : frame[key] - before[key]);
  return {
    clockDriftPpmMax: frame.clock_drift_ppm_max,
    clockErrorMsMax: frame.clock_error_ms_max,
    sessionsRefusedFull: added("sessions_refused_full"),
    lookupFailures: added("lookup_failures"),
  };
}
