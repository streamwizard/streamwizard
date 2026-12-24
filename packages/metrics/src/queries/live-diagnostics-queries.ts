import { fluxFrom, type Measurement } from "../buckets";
import { runFluxQuery } from "../query-client";

// What our side measured of one user's StreamWizard Live streams in a time
// range, for the staff page of a diagnostics bundle. Flux has no parameters, so
// the user id must be a UUID and the range two finite epoch-ms numbers before
// anything reaches the query text.

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** Points per event list, newest first. */
const EVENT_LIMIT = 500;
const WINDOW = "10s";
/** A query gives up after this, and the page shows the rest. */
const OPTIONS = { timeoutMs: 10_000 };

export interface LiveRange {
  fromMs: number;
  toMs: number;
}

/** The user filter and range bounds, or a throw when either is unsafe to put in Flux. */
function checked(userId: string, range: LiveRange): { user: string; start: string; stop: string } {
  if (!UUID.test(userId)) throw new Error("Invalid user id");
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

/** One pivoted Influx row (tableMeta.toObject) as a window row: `_time` and each field that holds a number. */
export function toWindowRow(row: Record<string, unknown>, fields: readonly string[]): LiveWindowRow {
  const out: LiveWindowRow = { time: String(row._time ?? "") };
  for (const f of fields) {
    const v = row[f];
    if (v !== null && v !== undefined && v !== "" && Number.isFinite(Number(v))) out[f] = Number(v);
  }
  return out;
}

function queryWindows(flux: string, fields: readonly string[]): Promise<LiveWindowRow[]> {
  return runFluxQuery(flux, (row) => toWindowRow(row, fields), OPTIONS);
}

export const LIVE_INGEST_FIELDS = [
  "kbps",
  "target_kbps",
  "rtt_ms",
  // Percent of the packets that should have arrived in the sample.
  "loss_pct",
  "drop_pct",
  "links",
  "links_alive",
] as const;

/** Two streams of one user at the same moment are averaged into one line. */
export function queryLiveIngestWindows(userId: string, range: LiveRange): Promise<LiveWindowRow[]> {
  return queryWindows(liveWindowsFlux("ingest_stream", userId, range, LIVE_INGEST_FIELDS, "mean"), LIVE_INGEST_FIELDS);
}

/** Every state the ingest reports (FeedHealth in crates/ingest/src/outage.rs), the best one first. */
const FEED_STATES = ["live", "recovering", "degraded", "down"];

/**
 * The worst feed state of each 10 s window, as its place in FEED_STATES: the last
 * one would miss an outage that starts and ends inside a window. `_time` is where
 * the window starts, so what the outage led to comes after it on a timeline.
 * The field has a filter of its own: the other fields are numbers, and Flux
 * doesn't compare those with a word.
 */
export function liveFeedStateFlux(userId: string, range: LiveRange): string {
  return `${source("ingest_stream", userId, range)}
      |> filter(fn: (r) => r._field == "feed_state")
      |> filter(fn: (r) => contains(value: r._value, set: ${fieldSet(FEED_STATES)}))
      |> map(fn: (r) => ({r with _value: ${FEED_STATES.slice(1).map((state, i) => `if r._value == "${state}" then ${i + 1} else `).join("")}0}))
      |> group()
      |> aggregateWindow(every: ${WINDOW}, fn: max, timeSrc: "_start", createEmpty: false)
      |> sort(columns: ["_time"])`;
}

export const toFeedState = (row: InfluxRow): { time: string; state: string } => ({
  time: str(row._time),
  state: FEED_STATES[Number(row._value)] ?? "",
});

export function queryLiveFeedStates(userId: string, range: LiveRange): Promise<{ time: string; state: string }[]> {
  return runFluxQuery(liveFeedStateFlux(userId, range), toFeedState, OPTIONS);
}

export const LIVE_OBS_GAUGES = ["congestion_max", "reconnects"] as const;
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

type InfluxRow = Record<string, unknown>;
const str = (v: unknown) => (v === null || v === undefined ? "" : String(v));
const strOrNull = (v: unknown) => str(v) || null;

export interface LiveObsInstanceEvent {
  time: string;
  event: string;
  reason: string | null;
}

export const toObsInstanceEvent = (row: InfluxRow): LiveObsInstanceEvent => ({
  time: str(row._time),
  event: str(row.event) || "unknown",
  reason: strOrNull(row.reason),
});

export function queryLiveObsInstanceEvents(userId: string, range: LiveRange): Promise<LiveObsInstanceEvent[]> {
  return runFluxQuery(liveEventsFlux("obs_instance_event", userId, range, false), toObsInstanceEvent, OPTIONS);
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

export const toSwitchDecision = (row: InfluxRow): LiveSwitchDecision => ({
  time: str(row._time),
  outcome: str(row.outcome) || "unknown",
  reason: str(row.reason),
  fromScene: strOrNull(row.from_scene),
  toScene: strOrNull(row.to_scene),
  detail: strOrNull(row.detail),
  error: strOrNull(row.error),
  sessionId: strOrNull(row.session_id),
});

export function queryLiveSwitchDecisions(userId: string, range: LiveRange): Promise<LiveSwitchDecision[]> {
  return runFluxQuery(liveEventsFlux("auto_switcher_decision", userId, range, true), toSwitchDecision, OPTIONS);
}

export interface LiveApiErrorEvent {
  time: string;
  action: string;
  reason: string;
  status: number;
}

export const toApiError = (row: InfluxRow): LiveApiErrorEvent => ({
  time: str(row._time),
  action: str(row.action) || "unknown",
  reason: str(row.reason),
  status: Number(row.status ?? 0),
});

export function queryLiveApiErrors(userId: string, range: LiveRange): Promise<LiveApiErrorEvent[]> {
  return runFluxQuery(liveEventsFlux("live_api_error", userId, range, false), toApiError, OPTIONS);
}
