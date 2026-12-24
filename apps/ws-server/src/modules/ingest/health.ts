import type { IngestNodeHealth } from "@repo/schemas/ws-server";
import type { IngestNodeHealthPoint } from "@repo/metrics";

type Totals = Pick<IngestNodeHealth, "sessions_refused_full" | "lookup_failures">;

// The totals in each node's previous frame, and when the socket it came in on opened.
const previous = new Map<string, { totals: Totals; connectedAt: number }>();

/**
 * The totals a node sends (since its ingest started) as what was added since
 * its previous frame. A lower total means the ingest restarted. The first
 * frame this process sees has nothing to compare with and adds nothing.
 *
 * A node that dials again can have two sockets for a moment. Its counts go on
 * from the old socket to the new one, and a frame that still comes in on the
 * old one after that adds nothing: its totals are from before.
 */
export function nodeHealthIncrease(nodeId: string, connectedAt: number, frame: IngestNodeHealth): IngestNodeHealthPoint {
  const last = previous.get(nodeId);
  const isLate = last !== undefined && connectedAt < last.connectedAt;
  const before = last && !isLate ? last.totals : frame;
  if (!isLate) previous.set(nodeId, { totals: { sessions_refused_full: frame.sessions_refused_full, lookup_failures: frame.lookup_failures }, connectedAt });
  const added = (key: keyof Totals) => (frame[key] < before[key] ? frame[key] : frame[key] - before[key]);
  return {
    clockDriftPpmMax: frame.clock_drift_ppm_max,
    clockErrorMsMax: frame.clock_error_ms_max,
    sessionsRefusedFull: added("sessions_refused_full"),
    lookupFailures: added("lookup_failures"),
  };
}
