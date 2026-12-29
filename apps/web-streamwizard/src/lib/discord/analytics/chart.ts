import type { DayPoint } from "./numbers";

// What the graphs of the days and hours need to know next to their numbers.

/** Everything about being live has this color, everything else the first one. */
export const LIVE_COLOR = "var(--chart-2)";

export type DayMetric = "messages" | "voice_seconds" | "reactions" | "active_members" | "joins";

/** Whether anybody counted this number on that day. A day without a count isn't a quiet day. */
export function isKnown(point: DayPoint, metric: DayMetric): boolean {
  if (metric === "active_members") return point.active_members !== null;
  // Old messages say nothing about voice and members.
  const onlyMessages = metric === "voice_seconds" || metric === "joins";
  return point.counted !== "not" && !(onlyMessages && point.readBack);
}

/** The days at the start that nobody counted. Null when the first day was. */
export function uncountedStart(points: readonly DayPoint[], metric: DayMetric): { from: string; to: string } | null {
  const first = points.findIndex((point) => isKnown(point, metric));
  const last = points[(first === -1 ? points.length : first) - 1];
  return last ? { from: points[0]!.day, to: last.day } : null;
}

const MINUTE_S = 60;
const HOUR_S = 3600;
/** Steps of a clock, so the scale never says "1 h 48 min". */
const TIME_STEPS_S = [1, 2, 5, 10, 15, 30].map((minutes) => minutes * MINUTE_S).concat([1, 2, 3, 4, 6, 8, 12, 24].map((hours) => hours * HOUR_S));
const PARTS = 3;

/** The lines of a scale of time, from nothing to just above the most. */
export function timeTicks(most: number): number[] {
  const step = TIME_STEPS_S.find((seconds) => seconds * PARTS >= most) ?? Math.ceil(most / PARTS / (24 * HOUR_S)) * 24 * HOUR_S;
  return Array.from({ length: PARTS + 1 }, (_, index) => index * step);
}
