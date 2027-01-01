import { afterAll, beforeAll, expect, mock, test } from "bun:test";
import type { Point } from "@influxdata/influxdb-client";

const written: { bucket: string; line: string | undefined }[] = [];
const realInflux = await import("@influxdata/influxdb-client");
mock.module("@influxdata/influxdb-client", () => ({
  ...realInflux,
  InfluxDB: class {
    getWriteApi(_org: string, bucket: string) {
      return { writePoint: (point: Point) => void written.push({ bucket, line: point.toLineProtocol() }) };
    }
  },
}));
const { trackCmsEvent } = await import("./cms-metrics");
const { trackJobRun } = await import("./job-metrics");
const { trackIngestNodeHealth, trackIngestStream } = await import("./ingest-metrics");
const { trackProbeResult } = await import("./probe-metrics");
const { trackLiveApiError } = await import("./live-api-metrics");

const VARIABLES = ["INFLUXDB_URL", "INFLUXDB_TOKEN", "INFLUXDB_ORG"] as const;
const before = VARIABLES.map((name) => process.env[name]);
beforeAll(() => {
  for (const name of VARIABLES) process.env[name] = "http://influx.test";
});
afterAll(() => {
  VARIABLES.forEach((name, i) => {
    if (before[i] === undefined) delete process.env[name];
    else process.env[name] = before[i];
  });
});

test("counts an event without saying whose or on which post, also from an app with no bucket", () => {
  trackCmsEvent("save_conflict");
  expect(written).toHaveLength(1);
  expect(written[0]!.bucket).toBe("rest-api");
  expect(written[0]!.line).toMatch(/^cms_event,event=save_conflict count=1i( \d+)?$/);
});

test("a failed call of the phone app is one point with codes only, in rest-api's bucket", () => {
  written.length = 0;
  trackLiveApiError({ userId: "user-1", action: "create", reason: "no_access", status: 403 });
  expect(written).toHaveLength(1);
  expect(written[0]!.bucket).toBe("rest-api");
  expect(written[0]!.line).toMatch(/^live_api_error,action=create,reason=no_access,status=403,user_id=user-1 count=1i( \d+)?$/);
});

test("a health check is one point with its status and time, also from an app with no bucket", () => {
  written.length = 0;
  trackProbeResult({ id: "rest-api", ok: true, statusCode: 200, latencyMs: 41.5 });
  // Nothing answered, so there is no status.
  trackProbeResult({ id: "obs-node:box 1", ok: false, latencyMs: 10_000 });
  // A service that says what it runs.
  trackProbeResult({ id: "site", ok: true, statusCode: 200, commit: "0123abc", latencyMs: 5 });
  // One that says whether it reaches what it needs. It answered, so it is up either way.
  trackProbeResult({ id: "site:ready", ok: true, statusCode: 200, ready: false, latencyMs: 5 });
  trackProbeResult({ id: "site:ready", ok: true, statusCode: 200, ready: true, latencyMs: 5 });
  expect(written.map(({ bucket }) => bucket)).toEqual(Array(5).fill("rest-api"));
  expect(written[3]!.line).toMatch(/^probe_result,probe=site:ready latency_ms=5,ok=1i,ready=0i,status=200i( \d+)?$/);
  expect(written[4]!.line).toMatch(/^probe_result,probe=site:ready latency_ms=5,ok=1i,ready=1i,status=200i( \d+)?$/);
  expect(written[2]!.line).toMatch(/^probe_result,probe=site commit="0123abc",latency_ms=5,ok=1i,status=200i( \d+)?$/);
  expect(written[0]!.line).toMatch(/^probe_result,probe=rest-api latency_ms=41.5,ok=1i,status=200i( \d+)?$/);
  expect(written[1]!.line).toMatch(/^probe_result,probe=obs-node:box\\ 1 latency_ms=10000,ok=0i( \d+)?$/);
});

test("an app that never called initMetrics still writes none of its other metrics", () => {
  trackJobRun("anything");
  expect(written.some((point) => point.line?.startsWith("job_run"))).toBe(false);
});

test("a node's health goes to the nodes' own bucket, without a clock the node didn't have", () => {
  written.length = 0;
  trackIngestNodeHealth("node-1", { sessionsRefusedFull: 2, lookupFailures: 0 });
  expect(written[0]!.bucket).toBe("ingest-nodes");
  expect(written[0]!.line).toMatch(/^host_system,node_id=node-1 ingest_lookup_failures=0i,ingest_sessions_refused_full=2i( \d+)?$/);
});

test("a sample of a stream is one point with the tags and fields older nodes write", () => {
  written.length = 0;
  trackIngestStream("user-1", {
    session_id: "session-1",
    protocol: "swl",
    stream_key_id: "key-1",
    node_id: "node-1",
    label: "My phone",
    feed_state: "live",
    kbps: 4500,
    loss_pct: 0.5,
    pkt_recv: Number.NaN,
    chosen_by_the_node: 7,
  });
  expect(written).toHaveLength(1);
  expect(written[0]!.bucket).toBe("ingest-nodes");
  // Every number is a float: one field name has one type in InfluxDB, whoever writes it.
  expect(written[0]!.line).toMatch(
    /^ingest_stream,protocol=swl,session_id=session-1,stream_key_id=key-1,user_id=user-1 feed_state="live",kbps=4500,label="My phone",loss_pct=0.5( \d+)?$/,
  );
});

test("the numbers older nodes don't have are fields of the point too", () => {
  written.length = 0;
  const added = { latency_start_ms: 1500, fps: 59.9, frames_lost: 2, freeze_ms: 40, target_kbps: 6000, floor_kbps: 800, links: 2, links_alive: 1 };
  trackIngestStream("user-1", { session_id: "session-1", protocol: "swl", ...added });
  const fields = written[0]!.line!.split(" ")[1]!.split(",");
  expect(fields.sort()).toEqual(Object.entries(added).map(([name, value]) => `${name}=${value}`).sort());
});
