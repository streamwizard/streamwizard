import { Point } from "@influxdata/influxdb-client";
import { BUCKETS } from "./buckets";
import { pushPoint } from "./influx-client";

export interface IngestNodeHealthPoint {
  /** The worst clock of the node's sessions; undefined when it has none. */
  clockDriftPpmMax?: number;
  clockErrorMsMax?: number;
  /** How many were added since the previous frame. */
  sessionsRefusedFull: number;
  lookupFailures: number;
}

/**
 * One point per node_health frame of an ingest node. The rule
 * ingest.node_silent and the fleet pages go by the age of the newest one. It
 * goes to the nodes' own bucket, next to what older nodes write themselves.
 */
export function trackIngestNodeHealth(nodeId: string, health: IngestNodeHealthPoint): void {
  const point = new Point("host_system")
    .tag("node_id", nodeId)
    .intField("ingest_sessions_refused_full", health.sessionsRefusedFull)
    .intField("ingest_lookup_failures", health.lookupFailures);
  if (health.clockDriftPpmMax !== undefined) point.floatField("ingest_clock_drift_ppm_max", health.clockDriftPpmMax);
  if (health.clockErrorMsMax !== undefined) point.floatField("ingest_clock_error_ms_max", health.clockErrorMsMax);
  pushPoint(point, BUCKETS.ingestNodes);
}
