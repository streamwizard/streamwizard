import { Point } from "@influxdata/influxdb-client";
import { BUCKETS } from "./buckets";
import { pushPoint } from "./influx-client";

// The ingest nodes' points in the ingest-nodes bucket. ingest-control wrote
// these on the node itself (ingest-server packages/metrics ingest-metrics.ts
// and system-metrics.ts); a Rust ingest has no ingest-control, so ws-server
// writes them from the frames on the node's socket (SWIRL-424). Tags and
// field names match the old writer: the alert rules and dashboards read them.

export interface IngestStreamSample {
  sessionId: string;
  userId: string;
  protocol: string;
  /** Tag when known: the stream key outlives the session (reconnects). */
  streamKeyId?: string;
  /** Mutable display name, so a field rather than a tag. */
  label?: string | null;
  /** A StreamWizard Live feed's outage state. */
  feedState?: string;
  /** Numeric stats; each finite one becomes a float field. */
  stats: Record<string, number>;
}

/** One ingest_stream point per live quality sample (~1/s per session). */
export function ingestStreamPoint(sample: IngestStreamSample): Point {
  const point = new Point("ingest_stream")
    .tag("session_id", sample.sessionId)
    .tag("user_id", sample.userId)
    .tag("protocol", sample.protocol);
  if (sample.streamKeyId) point.tag("stream_key_id", sample.streamKeyId);
  if (sample.label != null) point.stringField("label", sample.label);
  if (sample.feedState !== undefined) point.stringField("feed_state", sample.feedState);
  for (const [key, value] of Object.entries(sample.stats)) {
    if (Number.isFinite(value)) point.floatField(key, value);
  }
  return point;
}

export function trackIngestStreamSample(sample: IngestStreamSample): void {
  pushPoint(ingestStreamPoint(sample), BUCKETS.ingestNodes);
}

/** One host_system point for a node; each finite value a float field. */
export function hostSystemPoint(nodeId: string, fields: Record<string, number>): Point {
  const point = new Point("host_system").tag("node_id", nodeId);
  for (const [key, value] of Object.entries(fields)) {
    if (Number.isFinite(value)) point.floatField(key, value);
  }
  return point;
}

export function trackHostSystemSample(nodeId: string, fields: Record<string, number>): void {
  pushPoint(hostSystemPoint(nodeId, fields), BUCKETS.ingestNodes);
}
