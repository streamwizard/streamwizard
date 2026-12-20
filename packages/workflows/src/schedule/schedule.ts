import { z } from "zod";

/**
 * The "On a schedule" trigger's settings and the check of whether one is due.
 * Days and time are in the streamer's own timezone; the engine ticks once a
 * minute and starts every schedule due in that minute.
 */

/** 0 = Sunday ... 6 = Saturday, as `Date.getDay()` and Intl's weekday order. */
export const WEEKDAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"] as const;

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

/** The wall clock in a timezone at `now`: weekday 0-6, "HH:MM" and the date "YYYY-MM-DD". */
export function localClock(now: Date, timeZone: string): { weekday: number; time: string; date: string } {
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat("en-US", {
      timeZone,
      weekday: "long",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      hourCycle: "h23",
    })
      .formatToParts(now)
      .map((p) => [p.type, p.value]),
  );
  return {
    weekday: WEEKDAYS.indexOf(parts.weekday as (typeof WEEKDAYS)[number]),
    time: `${parts.hour}:${parts.minute}`,
    date: `${parts.year}-${parts.month}-${parts.day}`,
  };
}

/** Whether a schedule is due in the minute `now` falls in, by the streamer's own clock. */
export function isScheduleDue(schedule: Schedule, now: Date): boolean {
  const clock = localClock(now, schedule.timeZone);
  return schedule.days.includes(clock.weekday) && clock.time === schedule.time;
}

/** "Mon, Wed and Fri at 20:00", "Every day at 09:30". */
export function describeSchedule(schedule: Pick<Schedule, "days" | "time">): string {
  const days = [...schedule.days].sort((a, b) => ((a + 6) % 7) - ((b + 6) % 7));
  if (days.length === 7) return `Every day at ${schedule.time}`;
  const names = days.map((d) => (WEEKDAYS[d] ?? "").slice(0, 3));
  const list = names.length > 1 ? `${names.slice(0, -1).join(", ")} and ${names.at(-1)}` : (names[0] ?? "");
  return `${list} at ${schedule.time}`;
}

/** The instant a wall-clock date ("YYYY-MM-DD") and time ("HH:MM") mean in a timezone. */
export function zonedInstant(date: string, time: string, timeZone: string): Date {
  const [y, m, d] = date.split("-").map(Number);
  const [hh, mm] = time.split(":").map(Number);
  const wanted = Date.UTC(y ?? 1970, (m ?? 1) - 1, d ?? 1, hh ?? 0, mm ?? 0);
  let at = wanted;
  // Two rounds settle the zone's offset, including on a DST change day.
  for (let i = 0; i < 2; i++) {
    const clock = localClock(new Date(at), timeZone);
    const [cy, cm, cd] = clock.date.split("-").map(Number);
    const [ch, cmin] = clock.time.split(":").map(Number);
    at += wanted - Date.UTC(cy ?? 1970, (cm ?? 1) - 1, cd ?? 1, ch ?? 0, cmin ?? 0);
  }
  return new Date(at);
}

/** The first time after `now` a schedule's days and time come round, by its own clock. */
export function nextScheduleTime(schedule: Schedule, now: Date): Date {
  for (let ahead = 0; ahead <= 7; ahead++) {
    const day = localClock(new Date(now.getTime() + ahead * 86_400_000), schedule.timeZone);
    if (!schedule.days.includes(day.weekday)) continue;
    const at = zonedInstant(day.date, schedule.time, schedule.timeZone);
    if (at.getTime() > now.getTime()) return at;
  }
  // Only reached when the one day picked is today and its time has passed: a week on.
  const later = localClock(new Date(now.getTime() + 7 * 86_400_000), schedule.timeZone);
  return zonedInstant(later.date, schedule.time, schedule.timeZone);
}
