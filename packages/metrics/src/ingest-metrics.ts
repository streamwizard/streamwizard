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

/**
 * The numbers of a sample that become fields: the ones older nodes write
 * themselves, then, from latency_start_ms on, the ones they don't have. A list,
 * because the node chooses the names of its stats.
 */
const STREAM_FIELDS = [
  "kbps",
  "mbps_recv_rate",
  "mbps_bandwidth",
  "mbps_max_bw",
  "rtt_ms",
  "latency_ms",
  "pkt_recv",
  "pkt_recv_loss",
  "pkt_recv_drop",
  "pkt_recv_retrans",
  "pkt_recv_belated",
  "pkt_recv_undecrypt",
  "pkt_reorder_distance",
  "ms_rcv_buf",
  "byte_rcv_buf",
  "pkt_flight_size",
  "pkt_recv_loss_total",
  "pkt_recv_drop_total",
  "pkt_recv_undecrypt_total",
  "byte_recv_total",
  "loss_pct",
  "drop_pct",
  "retrans_pct",
  "av_skew_ms",
  "av_skew_raw_ms",
  "av_skew_raw_ms_min",
  "av_skew_raw_ms_max",
  "av_audio_pes_interval_ms",
  "av_skew_samples",
  "video_pes_count",
  "audio_pes_count",
  "latency_start_ms",
  "fps",
  "frames_lost",
  "freeze_ms",
  "target_kbps",
  "floor_kbps",
  "links",
  "links_alive",
] as const;

/** The parts of a streamwizard.ingest_stats payload that go into its point. */
export interface IngestStreamSample {
  session_id: string;
  protocol: string;
  stream_key_id?: string;
  label?: string;
  feed_state?: string;
  [stat: string]: unknown;
}

/**
 * One point per second and session, of a node that writes none itself: the
 * same tags and fields as older nodes write into the same bucket. The rule
 * ingest.stream_stall, the active streams and the A/V sync charts read it.
 */
export function trackIngestStream(userId: string, sample: IngestStreamSample): void {
  const point = new Point("ingest_stream")
    .tag("session_id", sample.session_id)
    .tag("user_id", userId)
    .tag("protocol", sample.protocol);
  if (sample.stream_key_id) point.tag("stream_key_id", sample.stream_key_id);
  for (const field of STREAM_FIELDS) {
    const value = sample[field];
    if (typeof value === "number" && Number.isFinite(value)) point.floatField(field, value);
  }
  if (sample.label) point.stringField("label", sample.label);
  if (sample.feed_state) point.stringField("feed_state", sample.feed_state);
  pushPoint(point, BUCKETS.ingestNodes);
}
