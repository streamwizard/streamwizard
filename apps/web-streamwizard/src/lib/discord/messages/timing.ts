import { localClock, nextScheduleTime, WEEKDAYS, zonedInstant } from "@repo/workflows/schedule/schedule";

// When a timed message goes out, the way a streamer picks it: how often, and a
// day and a time on their own clock. The database holds the next moment and
// the minutes between two of them.

const HOUR = 60;
const DAY = 24 * HOUR;
const WEEK = 7 * DAY;

/** How often. Null: only once. */
export const REPEATS: readonly { everyMinutes: number | null; label: string }[] = [
  { everyMinutes: HOUR, label: "Every hour" },
  ...[2, 3, 4, 6, 8, 12].map((hours) => ({ everyMinutes: hours * HOUR, label: `Every ${hours} hours` })),
  { everyMinutes: DAY, label: "Every day" },
  { everyMinutes: WEEK, label: "Every week" },
  { everyMinutes: 2 * WEEK, label: "Every 2 weeks" },
  { everyMinutes: null, label: "Only once" },
];

export interface MessageTiming {
  everyMinutes: number | null;
  /** 0 is Sunday. Counts for whole weeks. */
  weekday: number;
  /** "YYYY-MM-DD". Counts for only once. */
  date: string;
  /** "HH:MM". */
  time: string;
  timeZone: string;
}

export const isWeekly = ({ everyMinutes }: Pick<MessageTiming, "everyMinutes">): boolean => everyMinutes !== null && everyMinutes % WEEK === 0;
export const isHourly = ({ everyMinutes }: Pick<MessageTiming, "everyMinutes">): boolean => everyMinutes !== null && everyMinutes < DAY;

const MINUTE_MS = 60_000;
const EVERY_DAY = [0, 1, 2, 3, 4, 5, 6];
/** A time the clocks skip comes back within two days, or two weeks. */
const MOMENTS_TO_TRY = 3;

/**
 * The first moment after `now`, or null when it goes out once and that moment
 * has passed. A number of hours counts back from the picked time, so it doesn't
 * wait for that time to come. A day whose clock skips the time is passed over:
 * starting on it would move every later one too.
 */
export function firstRun({ everyMinutes, weekday, date, time, timeZone }: MessageTiming, now = new Date()): Date | null {
  if (everyMinutes === null) {
    // The clocks don't go back to the year 26, which is what a date field makes of two digits.
    if (date < localClock(now, timeZone).date) return null;
    const at = zonedInstant(date, time, timeZone);
    return at > now ? at : null;
  }
  const schedule = { days: isWeekly({ everyMinutes }) ? [weekday] : EVERY_DAY, time, timeZone };
  let at = nextScheduleTime(schedule, now);
  if (isHourly({ everyMinutes })) {
    const every = everyMinutes * MINUTE_MS;
    return new Date(at.getTime() - Math.floor((at.getTime() - now.getTime() - 1) / every) * every);
  }
  for (let tries = 1; tries < MOMENTS_TO_TRY && localClock(at, timeZone).time !== time; tries++) at = nextScheduleTime(schedule, at);
  return at;
}

/** "02:00, 08:00, 14:00 and 20:00": the times of a day that a number of hours comes to. Empty for every hour, and for days. */
export function timesOfDay({ everyMinutes, time }: Pick<MessageTiming, "everyMinutes" | "time">): string {
  if (everyMinutes === null || everyMinutes === HOUR || everyMinutes >= DAY) return "";
  const [hours = 0, minutes = "00"] = [Number(time.slice(0, 2)), time.slice(3)];
  const step = everyMinutes / HOUR;
  const times = Array.from({ length: 24 / step }, (_, index) => `${String((hours % step) + index * step).padStart(2, "0")}:${minutes}`);
  return `${times.slice(0, -1).join(", ")} and ${times.at(-1)}`;
}

/** A stored schedule the way the form shows it. */
export function timingOf(row: { every_minutes: number | null; next_run_at: string; timezone: string }): MessageTiming {
  return { everyMinutes: row.every_minutes, timeZone: row.timezone, ...localClock(new Date(row.next_run_at), row.timezone) };
}

/** Whether both mean the same moments. Then a save leaves the next one where it is. */
export const isSameTiming = (a: MessageTiming, b: MessageTiming): boolean =>
  a.everyMinutes === b.everyMinutes &&
  a.time === b.time &&
  a.timeZone === b.timeZone &&
  (!isWeekly(a) || a.weekday === b.weekday) &&
  (a.everyMinutes !== null || a.date === b.date);

/** "Every day at 20:00", "Every 2 weeks on Friday at 20:00". Of one that goes out once, the moment says it all. */
export function describeTiming(timing: MessageTiming): string {
  const { everyMinutes, weekday, time } = timing;
  if (everyMinutes === null) return "Only once";
  const label = REPEATS.find((repeat) => repeat.everyMinutes === everyMinutes)?.label ?? `Every ${everyMinutes} minutes`;
  if (isHourly(timing)) return label;
  if (!isWeekly(timing)) return `${label} at ${time}`;
  return everyMinutes === WEEK ? `Every ${WEEKDAYS[weekday]} at ${time}` : `${label} on ${WEEKDAYS[weekday]} at ${time}`;
}

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

/** "Fri 25 Dec, 20:00" on the clock of a time zone: the same words on the server and in every browser. */
export function describeMoment(at: string | Date, timeZone: string): string {
  const { weekday, date, time } = localClock(new Date(at), timeZone);
  const [, month, day] = date.split("-").map(Number);
  return `${WEEKDAYS[weekday]?.slice(0, 3)} ${day} ${MONTHS[(month ?? 1) - 1]}, ${time}`;
}

/** "Europe/Amsterdam" as "Amsterdam". */
export const placeOf = (timeZone: string): string => (timeZone.split("/").at(-1) ?? timeZone).replaceAll("_", " ");
