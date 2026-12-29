import { runFluxQuery, assertValidFluxDuration } from "../query-client";
import { fluxFrom } from "../buckets";
import { meanWithCount } from "./mean-with-count";

// The calls our services make to Twitch's Helix API (written by twitch-metrics.ts).
// The app tag is the rate limit bucket a call was charged to: "twitch-app" is the
// one every service shares, "twitch-client" stands for every streamer's own one.

export const TWITCH_OUTCOMES = ["OK", "Refused (4xx)", "Rate limited (429)", "Twitch error (5xx)", "No answer"] as const;
export type TwitchOutcome = (typeof TWITCH_OUTCOMES)[number];

/** How a call ended, from its status tag. "ERROR" is a call that never got an answer. */
export function twitchOutcome(status: string): TwitchOutcome {
  if (status === "429") return "Rate limited (429)";
  if (status.startsWith("5")) return "Twitch error (5xx)";
  if (status.startsWith("4")) return "Refused (4xx)";
  return /^[23]/.test(status) ? "OK" : "No answer";
}

/** Did Twitch itself fail? A refusal is about our request: a missing permission, a login that ended. */
export const isTwitchFailure = (outcome: TwitchOutcome): boolean => outcome === "Twitch error (5xx)" || outcome === "No answer";

export interface TwitchCallPoint {
  time: string;
  outcome: TwitchOutcome;
  count: number;
}

export interface TwitchLatencyPoint {
  time: string;
  bucket: string;
  /** Mean of this bucket in the window. */
  durationMs: number;
  /** How many calls that mean is over. */
  count: number;
}

export interface TwitchRemainingPoint {
  time: string;
  bucket: string;
  /** The fewest points that were left in the window. */
  remaining: number;
}

export interface TwitchEndpointStat {
  endpoint: string;
  method: string;
  calls: number;
  errors: number;
  /** Null for calls from before the time was measured. */
  avgDurationMs: number | null;
}

type Field = "count" | "ratelimit_remaining" | "duration_ms";

function twitchCalls(field: Field, range: string, groupBy: string[]): string {
  assertValidFluxDuration(range, "range");
  return `${fluxFrom("twitch_api_request", `-${range}`)}
      |> filter(fn: (r) => r._measurement == "twitch_api_request")
      |> filter(fn: (r) => r._field == "${field}")
      |> group(columns: [${["_field", ...groupBy].map((column) => `"${column}"`).join(", ")}])`;
}

/** How many calls ended how, per window. */
export async function queryTwitchCalls(range = "24h", window = "1h"): Promise<TwitchCallPoint[]> {
  assertValidFluxDuration(window, "window");
  const query = `
    ${twitchCalls("count", range, ["status"])}
      |> aggregateWindow(every: ${window}, fn: sum, createEmpty: false)
      |> yield(name: "twitch_calls")
  `;
  return runFluxQuery(query, (row) => ({ time: row._time ?? "", outcome: twitchOutcome(row.status ?? ""), count: Number(row._value) }));
}

/** How long Twitch took to answer, per window and rate limit bucket. */
export async function queryTwitchLatency(range = "24h", window = "1h"): Promise<TwitchLatencyPoint[]> {
  const query = `${meanWithCount(twitchCalls("duration_ms", range, ["app"]), window)}
      |> yield(name: "twitch_latency")
  `;
  return runFluxQuery(query, (row) => ({
    time: row._time ?? "",
    bucket: row.app ?? "unknown",
    durationMs: Number(row.mean),
    count: Number(row.count),
  }));
}

/** The lowest each rate limit bucket got, per window. */
export async function queryTwitchRateLimit(range = "24h", window = "1h"): Promise<TwitchRemainingPoint[]> {
  assertValidFluxDuration(window, "window");
  const query = `
    ${twitchCalls("ratelimit_remaining", range, ["app"])}
      |> aggregateWindow(every: ${window}, fn: min, createEmpty: false)
      |> yield(name: "twitch_rate_limit")
  `;
  return runFluxQuery(query, (row) => ({ time: row._time ?? "", bucket: row.app ?? "unknown", remaining: Number(row._value) }));
}

/** Calls, errors and response time per endpoint, busiest first. */
export async function queryTwitchEndpoints(range = "24h"): Promise<TwitchEndpointStat[]> {
  const counts = `
    ${twitchCalls("count", range, ["endpoint", "method", "status"])}
      |> sum()
      |> yield(name: "twitch_endpoint_counts")
  `;
  const means = `
    ${twitchCalls("duration_ms", range, ["endpoint", "method"])}
      |> mean()
      |> yield(name: "twitch_endpoint_means")
  `;
  const read = (query: string) =>
    runFluxQuery(query, (row) => ({
      endpoint: row.endpoint ?? "unknown",
      method: row.method ?? "unknown",
      status: row.status ?? "",
      value: Number(row._value),
    }));
  const [countRows, meanRows] = await Promise.all([read(counts), read(means)]);
  const keyOf = (row: { method: string; endpoint: string }) => `${row.method} ${row.endpoint}`;
  const meanOf = new Map(meanRows.map((row) => [keyOf(row), row.value]));
  const stats = new Map<string, TwitchEndpointStat>();
  for (const row of countRows) {
    const key = keyOf(row);
    const stat = stats.get(key) ?? { endpoint: row.endpoint, method: row.method, calls: 0, errors: 0, avgDurationMs: meanOf.get(key) ?? null };
    stat.calls += row.value;
    if (twitchOutcome(row.status) !== "OK") stat.errors += row.value;
    stats.set(key, stat);
  }
  return [...stats.values()].sort((a, b) => b.calls - a.calls);
}

/** All calls of the range, and how many of them Twitch itself failed (rule: twitch.error_rate). */
export async function queryTwitchFailures(range = "10m"): Promise<{ calls: number; failed: number }> {
  const query = `
    ${twitchCalls("count", range, ["status"])}
      |> sum()
      |> yield(name: "twitch_failures")
  `;
  const rows = await runFluxQuery(query, (row) => ({ outcome: twitchOutcome(row.status ?? ""), count: Number(row._value) }));
  const sum = (points: typeof rows) => points.reduce((total, point) => total + point.count, 0);
  return { calls: sum(rows), failed: sum(rows.filter((row) => isTwitchFailure(row.outcome))) };
}

/** The lowest each rate limit bucket got in the range (rule: twitch.rate_limit_low). */
export async function queryTwitchLowestRemaining(range = "1m"): Promise<{ bucket: string; remaining: number }[]> {
  const query = `
    ${twitchCalls("ratelimit_remaining", range, ["app"])}
      |> min()
      |> yield(name: "twitch_lowest_remaining")
  `;
  return runFluxQuery(query, (row) => ({ bucket: row.app ?? "unknown", remaining: Number(row._value) }));
}
