import { z } from "zod";

/**
 * The "On a schedule" trigger's settings and the check of whether one is due.
 * Days and time are in the streamer's own timezone; the engine ticks once a
 * minute and starts every schedule due in that minute.
 */

/** 0 = Sunday ... 6 = Saturday, as `Date.getDay()` and Intl's weekday order. */
export const WEEKDAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"] as const;
/** The days as choices for a check on a weekday value, Monday first like the schedule's own days. */
export const WEEKDAY_OPTIONS = [...WEEKDAYS.slice(1), WEEKDAYS[0]].map((day) => ({ value: day, label: day }));

export function isTimeZone(zone: string): boolean {
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: zone });
    return true;
  } catch {
    return false;
  }
}

export const ScheduleSchema = z.object({
  days: z
    .array(z.number().int().min(0).max(6))
    .min(1, "Pick at least one day.")
    .max(7)
    .refine((days) => new Set(days).size === days.length, "A day is picked twice."),
  /** "HH:MM", 24 hours. */
  time: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, "Set a time like 20:00."),
  timeZone: z.string().min(1).max(64).refine(isTimeZone, "That isn't a timezone."),
});
export type Schedule = z.infer<typeof ScheduleSchema>;

/** More than the timezones there are, so only odd spellings of them can reach it. */
const MAX_CLOCKS = 1000;
const clocks = new Map<string, Intl.DateTimeFormat>();

/** Kept per timezone: making one takes far longer than using it, and the engine reads every schedule's clock each minute. */
function clockOf(timeZone: string): Intl.DateTimeFormat {
  const kept = clocks.get(timeZone);
  if (kept) return kept;
  const clock = new Intl.DateTimeFormat("en-US", {
    timeZone,
    weekday: "long",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  });
  if (clocks.size >= MAX_CLOCKS) clocks.clear();
  clocks.set(timeZone, clock);
  return clock;
}

/** The wall clock in a timezone at `now`: weekday 0-6, "HH:MM" and the date "YYYY-MM-DD". */
export function localClock(now: Date, timeZone: string): { weekday: number; time: string; date: string } {
  const parts = Object.fromEntries(clockOf(timeZone).formatToParts(now).map((p) => [p.type, p.value]));
  return {
    weekday: WEEKDAYS.indexOf(parts.weekday as (typeof WEEKDAYS)[number]),
    time: `${parts.hour}:${parts.minute}`,
    date: `${parts.year}-${parts.month}-${parts.day}`,
  };
}

const MINUTE_MS = 60_000;
const DAY_MS = 86_400_000;

/**
 * What the local clock shows at an instant (a whole minute), as if it were
 * UTC. Days added to it are calendar days, also when one lasts 23 or 25 hours.
 */
function wallClock(at: number, timeZone: string): number {
  const { date, time } = localClock(new Date(at), timeZone);
  return Date.parse(`${date}T${time}Z`);
}

/** The start of a wall clock's day. */
function dayOf(wall: number): number {
  return wall - (wall % DAY_MS);
}

/** "HH:MM" as time since midnight. */
function timeOfDay(time: string): number {
  return Date.parse(`1970-01-01T${time}Z`);
}

/**
 * The instant the local clock shows `wanted`. When the clocks go back and it
 * comes twice, the first time; when they go forward and skip it, the first
 * minute after the jump.
 */
function instantOf(wanted: number, timeZone: string): number {
  const offsetAt = (at: number) => wallClock(at, timeZone) - at;
  const oldOffset = offsetAt(wanted - DAY_MS);
  const byOld = wanted - oldOffset;
  const byNew = wanted - offsetAt(wanted + DAY_MS);
  if (wallClock(byOld, timeZone) === wanted) return byOld;
  if (wallClock(byNew, timeZone) === wanted) return byNew;
  // Skipped: the jump is after `before` and no later than `after`.
  let before = byNew;
  let after = byOld;
  while (after - before > MINUTE_MS) {
    const middle = before + Math.floor((after - before) / MINUTE_MS / 2) * MINUTE_MS;
    if (offsetAt(middle) === oldOffset) before = middle;
    else after = middle;
  }
  return after;
}

/**
 * Whether a schedule is due in the minute `now` falls in, by the streamer's own
 * clock. Once per picked day, also when the clocks change (see `instantOf`).
 */
export function isScheduleDue(schedule: Schedule, now: Date): boolean {
  const minute = Math.floor(now.getTime() / MINUTE_MS) * MINUTE_MS;
  const clock = wallClock(minute, schedule.timeZone);
  const before = wallClock(minute - MINUTE_MS, schedule.timeZone);
  // The times that come round in this minute: its own, and the ones the clock just jumped over.
  for (let day = dayOf(before); day <= clock; day += DAY_MS) {
    const at = day + timeOfDay(schedule.time);
    if (at <= before || at > clock || !schedule.days.includes(new Date(day).getUTCDay())) continue;
    if (instantOf(at, schedule.timeZone) === minute) return true;
  }
  return false;
}

/** "Mon, Wed and Fri at 20:00", "Every day at 09:30". */
export function describeSchedule(schedule: Pick<Schedule, "days" | "time">): string {
  const days = [...schedule.days].sort((a, b) => ((a + 6) % 7) - ((b + 6) % 7));
  if (days.length === 7) return `Every day at ${schedule.time}`;
  const names = days.map((d) => (WEEKDAYS[d] ?? "").slice(0, 3));
  const list = names.length > 1 ? `${names.slice(0, -1).join(", ")} and ${names.at(-1)}` : (names[0] ?? "");
  return `${list} at ${schedule.time}`;
}

/** The instant a wall-clock date ("YYYY-MM-DD") and time ("HH:MM") mean in a timezone, by the same rule as a schedule. */
export function zonedInstant(date: string, time: string, timeZone: string): Date {
  return new Date(instantOf(Date.parse(`${date}T${time}Z`), timeZone));
}

/** The first time after `now` a schedule's days and time come round, by its own clock. */
export function nextScheduleTime(schedule: Schedule, now: Date): Date {
  const minute = Math.floor(now.getTime() / MINUTE_MS) * MINUTE_MS;
  const today = dayOf(wallClock(minute, schedule.timeZone));
  const startOn = (day: number) => new Date(instantOf(day + timeOfDay(schedule.time), schedule.timeZone));
  for (let ahead = 0; ahead < 7; ahead++) {
    const day = today + ahead * DAY_MS;
    if (!schedule.days.includes(new Date(day).getUTCDay())) continue;
    const at = startOn(day);
    if (at.getTime() > now.getTime()) return at;
  }
  // Only reached when the one day picked is today and its time has passed: a week on.
  return startOn(today + 7 * DAY_MS);
}
