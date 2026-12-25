import { runFluxQuery, assertValidFluxDuration } from "../query-client";
import type { CmsEvent } from "../cms-metrics";
import { fluxFrom, fluxFromAll, type Measurement } from "../buckets";

// Read side of the web-admin alert engine. Unlike the dashboard queries
// (time series for charts), every builder here answers one rule-evaluation
// question per entity: "what is the latest/aggregate value in the window?".
// Each environment has its own org, so the alert-worker only ever reads its
// own; the buckets come from buckets.ts.

/** Latest reading of every obs_node field, one row per node. */
export interface ObsNodeLatest {
  nodeId: string;
  time: string;
  fields: Record<string, number>;
}

const OBS_NODE_ALERT_FIELDS = [
  "cpu_pct",
  "ram_used_mb",
  "ram_total_mb",
  "gpu_temp_c",
  "gpu_util_pct",
  "vram_used_mb",
  "vram_total_mb",
  "nvenc_avg_fps",
  "nvenc_sessions",
  "encoder_util_pct",
  "power_draw_w",
  "max_encoder_sessions",
  "running_instance_count",
  "max_instances",
  "disk_used_pct",
] as const;

export async function queryLatestObsNodeFields(range = "10m"): Promise<ObsNodeLatest[]> {
  assertValidFluxDuration(range, "range");
  const query = `
    ${fluxFrom("obs_node", `-${range}`)}
      |> filter(fn: (r) => r._measurement == "obs_node")
      |> pivot(rowKey: ["_time"], columnKey: ["_field"], valueColumn: "_value")
      |> group(columns: ["node_id"])
      |> last(column: "_time")
      |> yield(name: "obs_node_latest")
  `;
  return runFluxQuery(query, (row) => ({
    nodeId: row.node_id ?? "unknown",
    time: row._time ?? "",
    fields: Object.fromEntries(
      OBS_NODE_ALERT_FIELDS.filter((f) => row[f] !== undefined && row[f] !== null).map((f) => [f, Number(row[f])]),
    ),
  }));
}

/** Latest reading of every host_system field (ingest boxes), one row per node. */
export interface HostSystemLatest {
  nodeId: string;
  time: string;
  fields: Record<string, number>;
}

const HOST_SYSTEM_ALERT_FIELDS = [
  "cpu_pct",
  "mem_used_mb",
  "mem_total_mb",
  "rx_bytes_per_sec",
  "tx_bytes_per_sec",
  "disk_used_pct",
  // Only a node_health frame has these, and only while a phone is connected.
  "ingest_clock_drift_ppm_max",
  "ingest_clock_error_ms_max",
] as const;

// A node that changes to another ingest stops some fields and starts others, and
// pivot() puts the rows of the one field after those of the other: not by time.
export async function queryLatestHostSystemFields(range = "10m"): Promise<HostSystemLatest[]> {
  assertValidFluxDuration(range, "range");
  const query = `
    ${fluxFrom("host_system", `-${range}`)}
      |> filter(fn: (r) => r._measurement == "host_system")
      |> pivot(rowKey: ["_time"], columnKey: ["_field"], valueColumn: "_value")
      |> group(columns: ["node_id"])
      |> sort(columns: ["_time"])
      |> last(column: "_time")
      |> yield(name: "host_system_latest")
  `;
  return runFluxQuery(query, (row) => ({
    nodeId: row.node_id ?? "unknown",
    time: row._time ?? "",
    fields: Object.fromEntries(
      HOST_SYSTEM_ALERT_FIELDS.filter((f) => row[f] !== undefined && row[f] !== null).map((f) => [f, Number(row[f])]),
    ),
  }));
}

/** What the node_health frames of one ingest node counted together, per field. */
export interface HostSystemSums {
  nodeId: string;
  sums: Record<string, number>;
}

/**
 * Adds up counting host_system fields over the range, one row per node. For the
 * fields that say how many were added since the node's previous frame. A node
 * that wrote none of them has no row.
 */
export async function queryHostSystemFieldSums(fields: readonly string[], range = "5m"): Promise<HostSystemSums[]> {
  assertValidFluxDuration(range, "range");
  if (fields.length === 0 || fields.some((field) => !/^[a-z0-9_]+$/.test(field))) {
    throw new Error(`Invalid host_system fields: ${fields.join(", ")}`);
  }
  const query = `
    ${fluxFrom("host_system", `-${range}`)}
      |> filter(fn: (r) => r._measurement == "host_system")
      |> filter(fn: (r) => ${fields.map((field) => `r._field == "${field}"`).join(" or ")})
      |> group(columns: ["node_id", "_field"])
      |> sum()
      |> yield(name: "host_system_sums")
  `;
  const rows = await runFluxQuery(query, (row) => ({ nodeId: row.node_id ?? "unknown", field: row._field ?? "", value: Number(row._value ?? 0) }));
  const byNode = new Map<string, Record<string, number>>();
  for (const { nodeId, field, value } of rows) byNode.set(nodeId, { ...byNode.get(nodeId), [field]: value });
  return [...byNode].map(([nodeId, sums]) => ({ nodeId, sums }));
}

// A field only a node_health frame writes (see ingest-metrics.ts), and one that
// only a node's own sampler does.
const HEALTH_FRAME_FIELD = "ingest_sessions_refused_full";
const HOST_SAMPLER_FIELD = "cpu_pct";

/**
 * The ingest nodes whose last host_system point came from a node_health frame.
 * Such a node answers no health check on its tailnet address: it is up while
 * its frames come in, and it only sends them while it is healthy. A silent one
 * stays in the list for the whole range.
 */
export async function queryNodesReportingHealth(range = "24h"): Promise<string[]> {
  assertValidFluxDuration(range, "range");
  const query = `
    ${fluxFrom("host_system", `-${range}`)}
      |> filter(fn: (r) => r._measurement == "host_system")
      |> filter(fn: (r) => r._field == "${HEALTH_FRAME_FIELD}" or r._field == "${HOST_SAMPLER_FIELD}")
      |> last()
      |> yield(name: "node_reports")
  `;
  return nodesReportingHealth(await runFluxQuery(query, (row) => ({ nodeId: row.node_id ?? "", field: row._field ?? "", time: row._time ?? "" })));
}

/** Of the last point per node and field: the nodes whose newest one is a health frame's. */
export function nodesReportingHealth(points: { nodeId: string; field: string; time: string }[]): string[] {
  const newest = new Map<string, { field: string; time: number }>();
  for (const { nodeId, field, time } of points) {
    const at = new Date(time).getTime();
    if (nodeId && at > (newest.get(nodeId)?.time ?? -Infinity)) newest.set(nodeId, { field, time: at });
  }
  return [...newest].filter(([, point]) => point.field === HEALTH_FRAME_FIELD).map(([nodeId]) => nodeId);
}

/** Latest reading of every Proxmox guest (qemu VM or lxc container), one row
 * per (PVE node, vmid). Written by PVE's own External Metric Server into the
 * proxmox bucket, not by our code. */
export interface ProxmoxGuestLatest {
  /** PVE node name (the `nodename` tag), equal to the PVE_HOSTS name. */
  nodename: string;
  vmid: number;
  /** Guest name (PVE puts it in the `host` tag). */
  name: string;
  type: "qemu" | "lxc";
  /** Last push for this guest; PVE pushes every ~10 s, stopped guests too. */
  time: string;
  /** PVE's status string: running, stopped, paused, … ("" if not seen). */
  status: string;
  /** Proxmox tags, lowercased. */
  tags: string[];
  /** cpu is a 0-1 fraction; mem/maxmem/disk/maxdisk are bytes (mem counts
   * guest page cache); pressureiosome is PSI percent. */
  fields: Record<string, number>;
}

const PROXMOX_GUEST_ALERT_FIELDS = ["cpu", "mem", "maxmem", "disk", "maxdisk", "pressureiosome"] as const;
const PROXMOX_GUEST_STRING_FIELDS = ["status", "tags"] as const;

/** PVE sends tags as one string: "a;b", "a b", or blank when there are none. */
export function parseProxmoxTags(raw: string | null | undefined): string[] {
  if (!raw) return [];
  return [...new Set(raw.split(/[;,\s]+/).map((t) => t.trim().toLowerCase()).filter(Boolean))].sort();
}

// Only the listed fields reach last(), one table per field, so the numeric
// and string fields never meet; rows are grouped per guest in TS instead of a
// pivot. The range is also how long a silent guest stays listed as "gone".
export async function queryLatestProxmoxGuests(range = "1h"): Promise<ProxmoxGuestLatest[]> {
  assertValidFluxDuration(range, "range");
  const query = `
    ${fluxFrom("system", `-${range}`)}
      |> filter(fn: (r) => r._measurement == "system")
      |> filter(fn: (r) => r.object == "qemu" or r.object == "lxc")
      |> filter(fn: (r) => ${[...PROXMOX_GUEST_ALERT_FIELDS, ...PROXMOX_GUEST_STRING_FIELDS].map((f) => `r._field == "${f}"`).join(" or ")})
      |> last()
      |> yield(name: "proxmox_guest_latest")
  `;
  const rows = await runFluxQuery(query, (row) => row);
  const guests = new Map<string, ProxmoxGuestLatest>();
  for (const row of rows) {
    const nodename = row.nodename ?? "unknown";
    const key = `${nodename}:${row.vmid}`;
    let guest = guests.get(key);
    if (!guest) {
      guest = {
        nodename,
        vmid: Number(row.vmid),
        name: row.host ?? "",
        type: row.object === "lxc" ? "lxc" : "qemu",
        time: "",
        status: "",
        tags: [],
        fields: {},
      };
      guests.set(key, guest);
    }
    if (row._field === "status") guest.status = row._value ?? "";
    else if (row._field === "tags") guest.tags = parseProxmoxTags(row._value);
    else {
      const value = Number(row._value);
      if (row._field && Number.isFinite(value)) guest.fields[row._field] = value;
    }
    if ((row._time ?? "") > guest.time) guest.time = row._time ?? "";
  }
  return [...guests.values()];
}

/** Latest CPU and memory of every PVE node (object=nodes). */
export interface ProxmoxNodeLatest {
  /** Node name, equal to the PVE_HOSTS name. */
  host: string;
  /** Last push from this node. A node silent for minutes is down or cut off. */
  time: string;
  /** cpustat: cpu (0-1), cpus, avg1. memory: memtotal, memused (= total −
   * available), memavailable, swaptotal, swapused (bytes). */
  fields: Record<string, number>;
}

export async function queryLatestProxmoxNodes(range = "1h"): Promise<ProxmoxNodeLatest[]> {
  assertValidFluxDuration(range, "range");
  const query = `
    ${fluxFrom("cpustat", `-${range}`)}
      |> filter(fn: (r) => r.object == "nodes")
      |> filter(fn: (r) =>
        (r._measurement == "cpustat" and (r._field == "cpu" or r._field == "cpus" or r._field == "avg1")) or
        (r._measurement == "memory" and (r._field == "memtotal" or r._field == "memused" or r._field == "memavailable" or r._field == "swaptotal" or r._field == "swapused")))
      |> last()
      |> yield(name: "proxmox_node_latest")
  `;
  const rows = await runFluxQuery(query, (row) => row);
  const nodes = new Map<string, ProxmoxNodeLatest>();
  for (const row of rows) {
    const host = row.host ?? "unknown";
    let node = nodes.get(host);
    if (!node) nodes.set(host, (node = { host, time: "", fields: {} }));
    const value = Number(row._value);
    if (row._field && Number.isFinite(value)) node.fields[row._field] = value;
    if ((row._time ?? "") > node.time) node.time = row._time ?? "";
  }
  return [...nodes.values()];
}

/** Most recent sample per ingest session in the window — stall detection
 * compares this against sessions the DB says are live. */
export interface IngestSessionActivity {
  sessionId: string;
  streamKeyId: string;
  userId: string;
  kbps: number;
  lastSeen: string;
}

export async function queryIngestStreamActivity(range = "2m"): Promise<IngestSessionActivity[]> {
  assertValidFluxDuration(range, "range");
  const query = `
    ${fluxFrom("ingest_stream", `-${range}`)}
      |> filter(fn: (r) => r._measurement == "ingest_stream")
      |> filter(fn: (r) => r._field == "kbps")
      |> group(columns: ["session_id"])
      |> last()
      |> yield(name: "ingest_activity")
  `;
  return runFluxQuery(query, (row) => ({
    sessionId: row.session_id ?? "unknown",
    streamKeyId: row.stream_key_id ?? "unknown",
    userId: row.user_id ?? "unknown",
    kbps: Number(row._value ?? 0),
    lastSeen: row._time ?? "",
  }));
}

/** One background job that is switched on (rule: job.stopped). */
export interface JobStatus {
  job: string;
  intervalMs: number;
  /** When the process that runs it started it, in ms. */
  startedAt: number;
  /** Its last run that did its work, in ms; null when there is none in a week. */
  lastRunAt: number | null;
}

/** The jobs that said they are on in the last `range`. */
export async function queryJobStatus(range = "15m"): Promise<JobStatus[]> {
  assertValidFluxDuration(range, "range");
  const query = `
    active = ${fluxFrom("job_active", `-${range}`)}
      |> filter(fn: (r) => r._measurement == "job_active")
      |> last()
    runs = ${fluxFrom("job_run", "-7d")}
      |> filter(fn: (r) => r._measurement == "job_run" and r._field == "count")
      |> last()
    union(tables: [active, runs])
      |> yield(name: "job_status")
  `;
  return jobStatusFromRows(await runFluxQuery(query, (row) => row));
}

/** Rows as Flux returns them: the last point of each field of each job. */
export function jobStatusFromRows(rows: Record<string, string | undefined>[]): JobStatus[] {
  const field = (job: string | undefined, name: string) => rows.find((r) => r.job === job && r._field === name);
  return rows.flatMap((row) => {
    if (row._field !== "interval_s" || !row.job) return [];
    const active = field(row.job, "active_s");
    const startedAt = Date.parse(active?._time ?? "") - Number(active?._value) * 1000;
    if (Number.isNaN(startedAt)) return [];
    const lastRunAt = Date.parse(field(row.job, "count")?._time ?? "");
    return [{ job: row.job, intervalMs: Number(row._value) * 1000, startedAt, lastRunAt: Number.isNaN(lastRunAt) ? null : lastRunAt }];
  });
}

/** Request and 5xx counts per service over the window (rule: api.5xx_rate). */
export interface HttpServiceErrorRate {
  service: string;
  total: number;
  errors5xx: number;
}

export async function queryHttpErrorRateByService(range = "5m"): Promise<HttpServiceErrorRate[]> {
  assertValidFluxDuration(range, "range");
  const query = `
    ${fluxFrom("http_request", `-${range}`)}
      |> filter(fn: (r) => r._measurement == "http_request")
      |> filter(fn: (r) => r._field == "duration_ms")
      |> group(columns: ["service", "status"])
      |> count()
      |> yield(name: "http_status_counts")
  `;
  const rows = await runFluxQuery(query, (row) => ({
    service: row.service ?? "unknown",
    status: row.status ?? "0",
    count: Number(row._value ?? 0),
  }));
  const byService = new Map<string, HttpServiceErrorRate>();
  for (const row of rows) {
    const entry = byService.get(row.service) ?? { service: row.service, total: 0, errors5xx: 0 };
    entry.total += row.count;
    if (row.status.startsWith("5")) entry.errors5xx += row.count;
    byService.set(row.service, entry);
  }
  return [...byService.values()];
}

/** p95 request latency per service over the window (rule: api.p95_latency). */
export interface HttpServiceP95 {
  service: string;
  p95Ms: number;
}

export async function queryHttpP95ByService(range = "10m"): Promise<HttpServiceP95[]> {
  assertValidFluxDuration(range, "range");
  const query = `
    ${fluxFrom("http_request", `-${range}`)}
      |> filter(fn: (r) => r._measurement == "http_request")
      |> filter(fn: (r) => r._field == "duration_ms")
      |> group(columns: ["service"])
      |> quantile(q: 0.95, method: "estimate_tdigest")
      |> yield(name: "http_p95")
  `;
  return runFluxQuery(query, (row) => ({
    service: row.service ?? "unknown",
    p95Ms: Number(row._value ?? 0),
  }));
}

const TAG_NAME_PATTERN = /^[a-zA-Z0-9_]+$/;
const MEASUREMENT_NAME_PATTERN = /^[a-zA-Z0-9_]+$/;

/**
 * Which tag values wrote to a measurement in the window, and when they last
 * did. The absence rules (node/service/pipeline silent) diff this against the
 * expected registry — Flux can't report entities that wrote nothing.
 */
export interface LastWriteByTag {
  tagValue: string;
  lastSeen: string;
}

export async function queryLastWriteByTag(
  measurement: Measurement,
  tag: string,
  range = "10m",
): Promise<LastWriteByTag[]> {
  assertValidFluxDuration(range, "range");
  if (!MEASUREMENT_NAME_PATTERN.test(measurement)) throw new Error(`Invalid measurement name: ${measurement}`);
  if (!TAG_NAME_PATTERN.test(tag)) throw new Error(`Invalid tag name: ${tag}`);
  const query = buildLastWriteByTagQuery(measurement, tag, range);
  return runFluxQuery(query, (row) => ({
    tagValue: row[tag] ?? "unknown",
    lastSeen: row._time ?? "",
  }));
}

// keep() must run before group(): a measurement with mixed field types (obs_node
// has float disk_used_pct next to integer instance counts) would otherwise merge
// float and integer _value columns into one table, and last() errors with
// "schema collision: cannot group float and integer types together".
// group() puts the series one after the other, not by time. An ingest node that
// got the Rust ingest has series that stopped (cpu_pct) next to ones that go on,
// so the last point of each is sorted before the newest is taken.
export function buildLastWriteByTagQuery(measurement: Measurement, tag: string, range: string): string {
  return `
    ${fluxFrom(measurement, `-${range}`)}
      |> filter(fn: (r) => r._measurement == "${measurement}")
      |> last()
      |> keep(columns: ["${tag}", "_time"])
      |> group(columns: ["${tag}"])
      |> sort(columns: ["_time"])
      |> last(column: "_time")
      |> yield(name: "last_write")
  `;
}

/** Total points written to every bucket in the window across ALL measurements
 * (rule: meta.pipeline_silent — 0 means the whole write path is dead). */
// count() can't aggregate _time, and counting _value fails once group() merges
// float and integer fields, so every point becomes a 1 and those are summed.
export async function queryBucketPointCount(range = "5m"): Promise<number> {
  assertValidFluxDuration(range, "range");
  const query = `
    ${fluxFromAll(`-${range}`)}
      |> keep(columns: ["_measurement"])
      |> map(fn: (r) => ({r with _value: 1}))
      |> group()
      |> sum()
      |> yield(name: "bucket_points")
  `;
  const rows = await runFluxQuery(query, (row) => Number(row._value ?? 0));
  return rows[0] ?? 0;
}

/** Sum of a count-style ws measurement over the window
 * (rules: ws.auth_failure_spike, ws.message_drops).
 *
 * excludeReasons drops rows whose `reason` tag matches — used to keep
 * expected-behavior counters (bot room_not_found: "someone is streaming but
 * nobody is watching") out of alerts that should only see real faults. */
export async function queryWsEventTotal(
  measurement: "ws_auth_failure" | "ws_message_drop",
  range = "5m",
  excludeReasons: readonly string[] = [],
): Promise<number> {
  assertValidFluxDuration(range, "range");
  for (const reason of excludeReasons) {
    if (!/^[a-z_]+$/.test(reason)) throw new Error(`Invalid reason tag: ${reason}`);
  }
  const reasonFilter = excludeReasons.length
    ? `|> filter(fn: (r) => ${excludeReasons.map((r) => `r.reason != "${r}"`).join(" and ")})`
    : "";
  const query = `
    ${fluxFrom(measurement, `-${range}`)}
      |> filter(fn: (r) => r._measurement == "${measurement}")
      |> filter(fn: (r) => r._field == "count")
      ${reasonFilter}
      |> group()
      |> sum()
      |> yield(name: "ws_event_total")
  `;
  const rows = await runFluxQuery(query, (row) => Number(row._value ?? 0));
  return rows[0] ?? 0;
}

/** Query error rate from the app-side supabase_query measurement
 * (rule: db.query_error_rate). */
export interface DbQueryErrorRate {
  total: number;
  errors: number;
}

export async function queryDbQueryErrorRate(range = "5m"): Promise<DbQueryErrorRate> {
  assertValidFluxDuration(range, "range");
  const query = `
    ${fluxFrom("supabase_query", `-${range}`)}
      |> filter(fn: (r) => r._measurement == "supabase_query")
      |> filter(fn: (r) => r._field == "duration_ms")
      |> group(columns: ["success"])
      |> count()
      |> yield(name: "db_query_counts")
  `;
  const rows = await runFluxQuery(query, (row) => ({
    success: row.success ?? "true",
    count: Number(row._value ?? 0),
  }));
  let total = 0;
  let errors = 0;
  for (const row of rows) {
    total += row.count;
    if (row.success === "false") errors += row.count;
  }
  return { total, errors };
}

/** The events the bot gets over its sockets. rest-api's webhooks keep coming
 *  when those are silent, so they don't count. Every event type is a series of its
 *  own: their last points are sorted before the newest is taken. */
export function buildEventsubLastEventQuery(range: string): string {
  assertValidFluxDuration(range, "range");
  return `
    ${fluxFrom("eventsub_event", `-${range}`)}
      |> filter(fn: (r) => r._measurement == "eventsub_event" and r.transport == "websocket")
      |> filter(fn: (r) => r._field == "count")
      |> last()
      |> group()
      |> sort(columns: ["_time"])
      |> last(column: "_time")
      |> yield(name: "eventsub_last")
  `;
}

/** Timestamp of the most recent EventSub delivery to the bot (rule: eventsub.silence). */
export async function queryEventsubLastEvent(range = "30m"): Promise<string | null> {
  const query = buildEventsubLastEventQuery(range);
  const rows = await runFluxQuery(query, (row) => row._time ?? "");
  return rows[0] || null;
}

/** Latest `eventsub_connection` point per service, shard and event tag (rule:
 * eventsub.disconnected). Written by the EventSub receiver's telemetry on
 * connect, loss and every reconnect attempt. Points from before shards had a
 * tag count as shard "0", which is the only shard the bot ran back then. */
export interface EventsubConnectionLatest {
  service: string;
  shardId: string;
  event: "connected" | "lost" | "reconnect_attempt" | string;
  time: string;
}

export async function queryEventsubConnectionLatest(range = "24h"): Promise<EventsubConnectionLatest[]> {
  assertValidFluxDuration(range, "range");
  const query = `
    ${fluxFrom("eventsub_connection", `-${range}`)}
      |> filter(fn: (r) => r._measurement == "eventsub_connection")
      |> filter(fn: (r) => r._field == "count")
      |> map(fn: (r) => ({ r with shard_id: if exists r.shard_id then r.shard_id else "0" }))
      |> group(columns: ["service", "shard_id", "event"])
      |> last(column: "_time")
      |> yield(name: "eventsub_connection_latest")
  `;
  return runFluxQuery(query, (row) => ({
    service: String(row.service ?? ""),
    shardId: String(row.shard_id ?? "0"),
    event: String(row.event ?? ""),
    time: row._time ?? "",
  }));
}

/** Latest `eventsub_shard` heartbeat per service and shard (rules:
 * eventsub.heartbeat_stale, eventsub.shards_degraded). The bot writes one
 * point per shard every 30s whatever the connection state, so a gap means
 * the process is gone, not the socket. */
export interface EventsubShardLatest {
  service: string;
  shardId: string;
  connected: boolean;
  time: string;
}

export async function queryEventsubShardLatest(range = "24h"): Promise<EventsubShardLatest[]> {
  assertValidFluxDuration(range, "range");
  const query = `
    ${fluxFrom("eventsub_shard", `-${range}`)}
      |> filter(fn: (r) => r._measurement == "eventsub_shard")
      |> filter(fn: (r) => r._field == "connected")
      |> group(columns: ["service", "shard_id"])
      |> last(column: "_time")
      |> yield(name: "eventsub_shard_latest")
  `;
  return runFluxQuery(query, (row) => ({
    service: String(row.service ?? ""),
    shardId: String(row.shard_id ?? ""),
    connected: Number(row._value) === 1,
    time: row._time ?? "",
  }));
}

/** Watchdog lifecycle events per OBS instance (rules: obs.instance_crash,
 * obs.instance_crash_loop). Written by obs-instance-manager on container
 * death and every auto-heal action it takes. */
export interface ObsInstanceEventCount {
  instanceId: string;
  nodeId: string;
  event: string;
  count: number;
}

export async function queryObsInstanceEvents(range = "10m"): Promise<ObsInstanceEventCount[]> {
  assertValidFluxDuration(range, "range");
  const query = `
    ${fluxFrom("obs_instance_event", `-${range}`)}
      |> filter(fn: (r) => r._measurement == "obs_instance_event")
      |> filter(fn: (r) => r._field == "count")
      |> group(columns: ["instance_id", "node_id", "event"])
      |> count()
      |> yield(name: "obs_instance_events")
  `;
  return runFluxQuery(query, (row) => ({
    instanceId: row.instance_id ?? "unknown",
    nodeId: row.node_id ?? "unknown",
    event: row.event ?? "unknown",
    count: Number(row._value ?? 0),
  }));
}

export interface CmsEventCount {
  event: CmsEvent;
  count: number;
}

/** How often each thing went wrong in the CMS over the range. One that didn't happen has no row. */
export async function queryCmsEvents(range = "1h"): Promise<CmsEventCount[]> {
  assertValidFluxDuration(range, "range");
  const query = `
    ${fluxFrom("cms_event", `-${range}`)}
      |> filter(fn: (r) => r._measurement == "cms_event" and r._field == "count")
      |> group(columns: ["event"])
      |> sum()
      |> yield(name: "cms_events")
  `;
  return runFluxQuery(query, (row) => ({
    event: row.event as CmsEvent,
    count: Number(row._value ?? 0),
  }));
}
