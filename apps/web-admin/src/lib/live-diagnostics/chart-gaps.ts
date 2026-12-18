import type { LiveWindowRow } from "@repo/metrics";

// The bundle's 10 s windows as chart points (SWIRL-506): epoch ms on a shared
// time axis, and an empty point in every gap (between sessions, or windows
// with no data) so the lines break there instead of joining across it.

export const WINDOW_MS = 10_000;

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
    if (prev && point.t - prev.t > 2 * stepMs) out.push({ t: prev.t + stepMs });
    out.push(point);
  }
  return out;
}
