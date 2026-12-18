import { fluxFrom, type Measurement } from "../buckets";
import { runFluxQuery } from "../query-client";

// The server side of one StreamWizard Live diagnostics bundle (SWIRL-498):
// one user's points in one absolute time range. Flux has no parameters, so
// the user id must be a UUID and the range two finite epoch-ms numbers
// before anything reaches the query text.

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** Points per event list, newest first. */
const EVENT_LIMIT = 500;
const WINDOW = "10s";

export interface LiveRange {
  fromMs: number;
  toMs: number;
}

/** The user filter and range bounds, or a throw when either is unsafe to put in Flux. */
function checked(userId: string, range: LiveRange): { user: string; start: string; stop: string } {
  if (!UUID_RE.test(userId)) throw new Error("Invalid user id");
  const { fromMs, toMs } = range;
  if (!Number.isFinite(fromMs) || !Number.isFinite(toMs) || fromMs >= toMs) throw new Error("Invalid range");
  const time = (ms: number) => `time(v: "${new Date(ms).toISOString()}")`;
  return { user: userId, start: time(fromMs), stop: time(toMs + 1) };
}

function source(measurement: Measurement, userId: string, range: LiveRange): string {
  const { user, start, stop } = checked(userId, range);
  return `${fluxFrom(measurement, start, stop)}
      |> filter(fn: (r) => r._measurement == "${measurement}" and r.user_id == "${user}")`;
}

const fieldSet = (fields: readonly string[]) => `[${fields.map((f) => `"${f}"`).join(", ")}]`;

/** 10 s windows of numeric fields, one row per window with a column per field. */
export function liveWindowsFlux(
  measurement: Measurement,
  userId: string,
  range: LiveRange,
  fields: readonly string[],
  fn: "mean" | "max" | "sum",
  counters = false,
): string {
  // Counters are cumulative per series: the per-point increase, before the
  // series (instances, restarts) are merged.
  return `${source(measurement, userId, range)}
      |> filter(fn: (r) => contains(value: r._field, set: ${fieldSet(fields)}))${counters ? "\n      |> difference(nonNegative: true)" : ""}
      |> toFloat()
      |> group(columns: ["_field"])
      |> aggregateWindow(every: ${WINDOW}, fn: ${fn}, createEmpty: false)
      |> pivot(rowKey: ["_time"], columnKey: ["_field"], valueColumn: "_value")
      |> sort(columns: ["_time"])`;
}

export type LiveWindowRow = { time: string } & Record<string, number | string>;

async function queryWindows(flux: string, fields: readonly string[]): Promise<LiveWindowRow[]> {
  return runFluxQuery(flux, (row) => {
    const out: LiveWindowRow = { time: row._time ?? "" };
    for (const f of fields) {
      const v = Number(row[f]);
      if (row[f] !== undefined && row[f] !== "" && Number.isFinite(v)) out[f] = v;
    }
    return out;
  });
}

export const LIVE_INGEST_FIELDS = [
  "kbps",
  "target_kbps",
  "rtt_ms",
  "pkt_recv_loss",
  "pkt_recv_drop",
  "links",
  "links_alive",
  "frames_lost",
  "freeze_ms",
  "fps",
] as const;

// shortcut: two streams of one user at once are averaged into one line; split by session_id if that turns out to matter.
export function queryLiveIngestWindows(userId: string, range: LiveRange): Promise<LiveWindowRow[]> {
  return queryWindows(liveWindowsFlux("ingest_stream", userId, range, LIVE_INGEST_FIELDS, "mean"), LIVE_INGEST_FIELDS);
}

/** The feed state at the end of each 10 s window. */
export function liveFeedStateFlux(userId: string, range: LiveRange): string {
  return `${source("ingest_stream", userId, range)}
      |> filter(fn: (r) => r._field == "feed_state")
      |> group()
      |> aggregateWindow(every: ${WINDOW}, fn: last, createEmpty: false)
      |> sort(columns: ["_time"])`;
}

export function queryLiveFeedStates(userId: string, range: LiveRange): Promise<{ time: string; state: string }[]> {
  return runFluxQuery(liveFeedStateFlux(userId, range), (row) => ({ time: row._time ?? "", state: String(row._value ?? "") }));
}

export const LIVE_OBS_GAUGES = ["kbps", "congestion_max", "reconnects"] as const;
export const LIVE_OBS_COUNTERS = ["dropped_frames", "encode_skipped_frames", "render_lagged_frames"] as const;

/** Cloud OBS output per 10 s: the worst gauge and the frames dropped, skipped and lagged in the window. */
export async function queryLiveObsOutputWindows(userId: string, range: LiveRange): Promise<LiveWindowRow[]> {
  const [gauges, counters] = await Promise.all([
    queryWindows(liveWindowsFlux("obs_output", userId, range, LIVE_OBS_GAUGES, "max"), LIVE_OBS_GAUGES),
    queryWindows(liveWindowsFlux("obs_output", userId, range, LIVE_OBS_COUNTERS, "sum", true), LIVE_OBS_COUNTERS),
  ]);
  const byTime = new Map<string, LiveWindowRow>();
  for (const row of [...gauges, ...counters]) byTime.set(row.time, { ...byTime.get(row.time), ...row });
  return [...byTime.values()].sort((a, b) => a.time.localeCompare(b.time));
}

/** The newest points of an event measurement as rows (pivoted when `pivot`), newest first. */
export function liveEventsFlux(measurement: Measurement, userId: string, range: LiveRange, pivot: boolean): string {
  const shape = pivot
    ? `|> pivot(rowKey: ["_time"], columnKey: ["_field"], valueColumn: "_value")`
    : `|> filter(fn: (r) => r._field == "count")`;
  return `${source(measurement, userId, range)}
      ${shape}
      |> group()
      |> sort(columns: ["_time"], desc: true)
      |> limit(n: ${EVENT_LIMIT})`;
}

export interface LiveObsInstanceEvent {
  time: string;
  event: string;
  reason: string | null;
}

export function queryLiveObsInstanceEvents(userId: string, range: LiveRange): Promise<LiveObsInstanceEvent[]> {
  return runFluxQuery(liveEventsFlux("obs_instance_event", userId, range, false), (row) => ({
    time: row._time ?? "",
    event: row.event ?? "unknown",
    reason: row.reason || null,
  }));
}

export interface LiveSwitchDecision {
  time: string;
  outcome: string;
  reason: string;
  fromScene: string | null;
  toScene: string | null;
  detail: string | null;
  error: string | null;
  sessionId: string | null;
}

export function queryLiveSwitchDecisions(userId: string, range: LiveRange): Promise<LiveSwitchDecision[]> {
  return runFluxQuery(liveEventsFlux("auto_switcher_decision", userId, range, true), (row) => ({
    time: row._time ?? "",
    outcome: row.outcome ?? "unknown",
    reason: row.reason ?? "",
    fromScene: row.from_scene || null,
    toScene: row.to_scene || null,
    detail: row.detail || null,
    error: row.error || null,
    sessionId: row.session_id || null,
  }));
}

export interface LiveApiErrorEvent {
  time: string;
  action: string;
  reason: string;
  status: number;
}

export function queryLiveApiErrors(userId: string, range: LiveRange): Promise<LiveApiErrorEvent[]> {
  return runFluxQuery(liveEventsFlux("live_api_error", userId, range, false), (row) => ({
    time: row._time ?? "",
    action: row.action ?? "unknown",
    reason: row.reason ?? "",
    status: Number(row.status ?? 0),
  }));
}
