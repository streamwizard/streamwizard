import type { LiveWindowRow } from "@repo/metrics";

// The bundle's 10 s windows as chart points (SWIRL-506): epoch ms on a shared
// time axis, and an empty point in every gap (between sessions, or more than
// 3 windows with no data) so the lines break there instead of joining across
// it. A window or two missing stays joined: that is jitter, not a gap.

export const WINDOW_MS = 10_000;
/** A longer stretch without a point breaks the line. */
export const GAP_WINDOWS = 3;

export type ChartPoint = { t: number } & Record<string, number>;

export function withGaps(rows: readonly LiveWindowRow[], stepMs = WINDOW_MS): ChartPoint[] {
  const points = rows
    .map((row) => {
      const point: ChartPoint = { t: Date.parse(row.time) };
      for (const [key, value] of Object.entries(row)) if (key !== "time" && typeof value === "number") point[key] = value;
      return point;
    })
    .filter((p) => Number.isFinite(p.t))
    .sort((a, b) => a.t - b.t);

  const out: ChartPoint[] = [];
  for (const point of points) {
    const prev = out.at(-1);
    // A point with only a time: every series is missing there, so Recharts breaks the line.
    if (prev && point.t - prev.t > GAP_WINDOWS * stepMs) out.push({ t: prev.t + stepMs });
    out.push(point);
  }
  return out;
}

/**
 * The charts' shared x-domain: from the first to the last thing they draw
 * (window rows, switches, feed periods), padded 3% each side, so the data
 * isn't squeezed into one edge of the 12 h query range. A feed period still
 * open at the end of the range only counts with its start. The whole range
 * when there is nothing to draw.
 */
export function dataDomain(
  rowSets: readonly (readonly LiveWindowRow[] | null)[],
  marks: { feed: readonly { fromMs: number; toMs: number }[]; switches: readonly { timeMs: number }[] },
  range: [number, number],
): [number, number] {
  const times = [
    ...rowSets.flatMap((rows) => (rows ?? []).map((r) => Date.parse(r.time))),
    ...marks.switches.map((m) => m.timeMs),
    ...marks.feed.flatMap((p) => (p.toMs < range[1] ? [p.fromMs, p.toMs] : [p.fromMs])),
  ].filter((t) => Number.isFinite(t) && t >= range[0] && t <= range[1]);
  if (times.length === 0) return range;
  const from = Math.min(...times);
  const to = Math.max(...times);
  // One window of room when everything sits at one moment.
  const pad = Math.max((to - from) * 0.03, WINDOW_MS);
  return [Math.max(range[0], from - pad), Math.min(range[1], to + pad)];
}

/** What every chart of a bundle shares: the x-domain, feed periods and switches. */
export interface ChartMarks {
  domain: [number, number];
  feed: { state: "down" | "degraded"; fromMs: number; toMs: number }[];
  switches: { timeMs: number; title: string; problem: boolean }[];
}
