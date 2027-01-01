import { Point } from "@influxdata/influxdb-client";
import { BUCKETS } from "./buckets";
import { pushPoint } from "./influx-client";

/** What one health check found. */
export interface ProbeSample {
  /** The probe's fixed name, such as "rest-api" or "obs-node:<name>". */
  id: string;
  ok: boolean;
  /** The HTTP status, when there was an answer over HTTP. */
  statusCode?: number;
  /** The commit the service runs, when it says so. */
  commit?: string;
  /** Whether it reaches what it needs, when it says so. An app that isn't ready still answers, so `ok` stays true. */
  ready?: boolean;
  latencyMs: number;
}

/**
 * One point per check. `ok` is 1 or 0, so the mean over a day is the uptime of
 * that day. No error text: it can hold an address.
 */
export function probeResultPoint({ id, ok, statusCode, commit, ready, latencyMs }: ProbeSample): Point {
  const point = new Point("probe_result").tag("probe", id).intField("ok", ok ? 1 : 0).floatField("latency_ms", latencyMs);
  if (statusCode !== undefined) point.intField("status", statusCode);
  if (commit !== undefined) point.stringField("commit", commit);
  if (ready !== undefined) point.intField("ready", ready ? 1 : 0);
  return point;
}

/** The bucket is named because alert-worker has none of its own (it doesn't call initMetrics). */
export function trackProbeResult(sample: ProbeSample): void {
  pushPoint(probeResultPoint(sample), BUCKETS.restApi);
}
