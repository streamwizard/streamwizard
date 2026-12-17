/** The times the Wait slider snaps to, in seconds. Typed values may go past the last one. */
export const SLIDER_STOPS = [
  1, 2, 3, 5, 10, 15, 20, 30, 45, 60, 90, 120, 180, 300, 600, 900, 1200, 1800, 2700, 3600,
] as const;

export const UNITS = [
  { value: "s", label: "sec", seconds: 1 },
  { value: "m", label: "min", seconds: 60 },
  { value: "h", label: "hr", seconds: 3600 },
] as const;

export type DurationUnit = (typeof UNITS)[number]["value"];

function unitSeconds(unit: DurationUnit): number {
  return UNITS.find((u) => u.value === unit)?.seconds ?? 1;
}

/** The slider position closest to a number of seconds; past the last stop it sits at the end. */
export function nearestStop(seconds: number): number {
  let best = 0;
  for (let i = 1; i < SLIDER_STOPS.length; i++) {
    if (Math.abs(SLIDER_STOPS[i] - seconds) < Math.abs(SLIDER_STOPS[best] - seconds)) best = i;
  }
  return best;
}

/** The largest unit that shows the time as a whole number: 120 is 2 min, 90 stays 90 sec. */
export function bestUnit(seconds: number): DurationUnit {
  if (seconds >= 3600 && seconds % 3600 === 0) return "h";
  if (seconds >= 60 && seconds % 60 === 0) return "m";
  return "s";
}

/** A number of seconds as the amount in a unit, rounded to 2 decimals (90 s in min is 1.5). */
export function inUnit(seconds: number, unit: DurationUnit): number {
  return Math.round((seconds / unitSeconds(unit)) * 100) / 100;
}

/** What the streamer typed, as whole seconds between min and max; undefined when it's not a number. */
export function toSeconds(raw: string, unit: DurationUnit, min: number, max: number): number | undefined {
  if (raw.trim() === "") return undefined;
  const amount = Number(raw.replace(",", "."));
  if (!Number.isFinite(amount)) return undefined;
  return Math.min(max, Math.max(min, Math.round(amount * unitSeconds(unit))));
}

/** "1 hr 30 min", "2 min 5 sec", "45 sec". */
export function describeSeconds(seconds: number): string {
  const h = Math.floor(seconds / 3600);
  const m = Math.floor((seconds % 3600) / 60);
  const s = seconds % 60;
  const parts = [h && `${h} hr`, m && `${m} min`, s && `${s} sec`].filter(Boolean);
  return parts.length ? parts.join(" ") : "0 sec";
}
