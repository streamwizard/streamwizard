import { fluxFrom } from "../buckets";
import { runFluxQuery } from "../query-client";

// The results of alert-worker's health checks (../probe-metrics.ts): what each
// check found last, and how much of the time it was up.

/** What the newest run of one check found. */
export interface ProbeLatest {
  probe: string;
  ok: boolean;
  /** Whether the service said it reaches what it needs. Left out when that run didn't say. */
  ready?: boolean;
  latencyMs: number;
  checkedAt: string;
}

/** The newest result of every check that ran in the last 30 days, also of one that doesn't run anymore. */
export async function queryProbeLatest(): Promise<ProbeLatest[]> {
  const query = `
    ${fluxFrom("probe_result", "-30d")}
      |> filter(fn: (r) => r._measurement == "probe_result" and (r._field == "ok" or r._field == "latency_ms" or r._field == "ready"))
      |> last()
      |> toFloat()
      |> pivot(rowKey: ["_time", "probe"], columnKey: ["_field"], valueColumn: "_value")
      |> yield(name: "probe_latest")
  `;
  const rows = await runFluxQuery(query, (row): ProbeLatest | null =>
    // A run that didn't say `ready` leaves the last one that did in a row of its own, without `ok`. That one is old news.
    row.ok == null
      ? null
      : {
          probe: row.probe ?? "unknown",
          ok: Number(row.ok) === 1,
          ...(row.ready != null && { ready: Number(row.ready) === 1 }),
          latencyMs: Number(row.latency_ms),
          checkedAt: row._time ?? "",
        },
  );
  return rows.filter((row) => row !== null);
}

/** The commit every service said it runs, the last time it said so. One that never does is left out. */
export async function queryProbeCommits(): Promise<Record<string, string>> {
  const query = `
    ${fluxFrom("probe_result", "-30d")}
      |> filter(fn: (r) => r._measurement == "probe_result" and r._field == "commit")
      |> last()
      |> yield(name: "probe_commits")
  `;
  const rows = await runFluxQuery(query, (row) => [row.probe ?? "unknown", row._value ?? ""] as const);
  return Object.fromEntries(rows.filter(([, commit]) => commit !== ""));
}

/** When every probe was last up. One that wasn't in the last 30 days is left out. Reads every check of that time, so ask only when something isn't up. */
export async function queryProbeLastUp(): Promise<Record<string, string>> {
  const query = `
    ${fluxFrom("probe_result", "-30d")}
      |> filter(fn: (r) => r._measurement == "probe_result" and r._field == "ok" and r._value == 1)
      |> last()
      |> yield(name: "probe_last_up")
  `;
  const rows = await runFluxQuery(query, (row) => [row.probe ?? "unknown", row._time ?? ""] as const);
  return Object.fromEntries(rows.filter(([, time]) => time !== ""));
}

/** The uptime of every probe in equal parts, the last of which holds now. */
export const UPTIME_PERIODS = {
  "24h": { parts: 24, partMs: 3_600_000, window: "1h" },
  "7d": { parts: 28, partMs: 6 * 3_600_000, window: "6h" },
  "30d": { parts: 30, partMs: 24 * 3_600_000, window: "1d" },
} as const;

export type UptimePeriod = keyof typeof UPTIME_PERIODS;

export interface ProbeUptime {
  /** 0 to 1 over the whole period. Null when nothing was checked in it. */
  share: number | null;
  /** 0 to 1 per part, oldest first. Null for a part without a check: that says nothing about the service. */
  parts: (number | null)[];
}

/** What InfluxDB gives per probe and window. `time` is the end of the window, which is now for the last one. */
export interface UptimeRow {
  probe: string;
  time: string;
  up: number;
  checks: number;
}

/** When the first part of a period starts: parts end on whole hours or days (UTC), like InfluxDB's windows. */
export function periodStart(period: UptimePeriod, now: number): number {
  const { parts, partMs } = UPTIME_PERIODS[period];
  return (Math.floor(now / partMs) - parts + 1) * partMs;
}

/** Puts the windows of every probe in their part. A period's share counts checks, so a part with few of them weighs less. */
export function uptimePerProbe(rows: UptimeRow[], period: UptimePeriod, now: number): Record<string, ProbeUptime> {
  const { parts, partMs } = UPTIME_PERIODS[period];
  const start = periodStart(period, now);
  const probes = new Map<string, { up: number; checks: number; parts: (number | null)[] }>();
  for (const { probe, time, up, checks } of rows) {
    const part = Math.ceil((Date.parse(time) - start) / partMs) - 1;
    if (part < 0 || part >= parts || checks === 0) continue;
    const sum = probes.get(probe) ?? { up: 0, checks: 0, parts: Array<number | null>(parts).fill(null) };
    sum.up += up;
    sum.checks += checks;
    sum.parts[part] = up / checks;
    probes.set(probe, sum);
  }
  return Object.fromEntries([...probes].map(([probe, sum]) => [probe, { share: sum.up / sum.checks, parts: sum.parts }]));
}

/** The uptime of every probe over a period. A probe without a check in it is left out. */
export async function queryProbeUptime(period: UptimePeriod, now = Date.now()): Promise<Record<string, ProbeUptime>> {
  const { window } = UPTIME_PERIODS[period];
  const start = new Date(periodStart(period, now)).toISOString();
  const query = `
    data = ${fluxFrom("probe_result", start, new Date(now).toISOString())}
      |> filter(fn: (r) => r._measurement == "probe_result" and r._field == "ok")
    up = data
      |> aggregateWindow(every: ${window}, fn: sum, createEmpty: false)
      |> set(key: "_field", value: "up")
    checks = data
      |> aggregateWindow(every: ${window}, fn: count, createEmpty: false)
      |> set(key: "_field", value: "checks")
    union(tables: [up, checks])
      |> pivot(rowKey: ["_time", "probe"], columnKey: ["_field"], valueColumn: "_value")
      |> yield(name: "probe_uptime")
  `;
  const rows = await runFluxQuery(query, (row) => ({
    probe: row.probe ?? "unknown",
    time: row._time ?? "",
    up: Number(row.up),
    checks: Number(row.checks),
  }));
  return uptimePerProbe(rows, period, now);
}
