// When a timed message goes out. No client here, so the dashboard can show the
// next moment before anything is saved. restart_discord_posting() counts the
// same way in SQL.

const MINUTE_MS = 60_000;
const DAY_MINUTES = 1440;
const DAY_MS = DAY_MINUTES * MINUTE_MS;
/** Some intervals of whole years are on the day of the clock change several times in a row. */
const MOMENTS_TO_TRY = 10;

/** What the clock in a time zone shows at an instant, as if it were UTC: days added to it are calendar days. */
function wallClock(at: number, timeZone: string): number {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone,
    year: "numeric",
    month: "numeric",
    day: "numeric",
    hour: "numeric",
    minute: "numeric",
    second: "numeric",
    hourCycle: "h23",
  }).formatToParts(at);
  const part = (type: Intl.DateTimeFormatPartTypes) =>
    Number(parts.find((candidate) => candidate.type === type)?.value);
  const second = Date.UTC(part("year"), part("month") - 1, part("day"), part("hour"), part("minute"), part("second"));
  return second + (at % 1000);
}

/**
 * The instant a clock in a time zone shows this. A time that comes twice when
 * the clocks go back is the second one, as in Postgres. Null for a time they
 * skip in spring.
 */
function instantOf(wall: number, timeZone: string): number | null {
  // What it is with the offset from before a clock change, and from after it.
  const candidates = [wall - DAY_MS, wall + DAY_MS].map((near) => wall - (wallClock(near, timeZone) - near));
  const shown = candidates.filter((at) => wallClock(at, timeZone) === wall);
  return shown.length > 0 ? Math.max(...shown) : null;
}

export interface ScheduleTiming {
  /** The moment to count from: the first one, or the last one that was planned. */
  next_run_at: string;
  /** Null: only once. */
  every_minutes: number | null;
  timezone: string;
}

/**
 * The first moment of a schedule after `now`, or null when it only had the one
 * and that has passed. Moments that were missed are skipped. An interval of
 * whole days keeps its time on the clock when the clocks change, and has no
 * moment on a day that skips that time; any other counts the minutes that pass.
 */
export function nextScheduleRun(
  { next_run_at, every_minutes, timezone }: ScheduleTiming,
  now = new Date(),
): Date | null {
  const planned = Date.parse(next_run_at);
  if (planned > now.getTime()) return new Date(planned);
  if (every_minutes === null) return null;

  const missed = Math.floor((now.getTime() - planned) / (every_minutes * MINUTE_MS));
  if (every_minutes % DAY_MINUTES !== 0) return new Date(planned + (missed + 1) * every_minutes * MINUTE_MS);

  const wall = wallClock(planned, timezone);
  // Never the planned one itself: a time that comes twice isn't two moments.
  for (let times = Math.max(missed, 1); times <= missed + MOMENTS_TO_TRY; times++) {
    const at = instantOf(wall + times * every_minutes * MINUTE_MS, timezone);
    if (at !== null && at > now.getTime()) return new Date(at);
  }
  throw new Error(`No next moment for a message every ${every_minutes} minutes in ${timezone}`);
}
