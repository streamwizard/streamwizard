// How web-admin writes a moment. Components show one with `LocalTime`, which
// makes sure it is in the reader's own time zone. Pure.

export type TimeFormat =
  /** "20 Oct 2026, 09:05" */
  | "full"
  /** "20 Oct, 09:05" */
  | "short"
  /** "20 Oct, 09:05:12" */
  | "seconds"
  /** "Tue 20 Oct, 09:05" */
  | "weekday"
  /** "Tuesday 20 October" */
  | "weekdayDate"
  /** "20 Oct 2026" */
  | "date"
  /** "20 October 2026" */
  | "day"
  /** "20 Oct" */
  | "monthDay"
  /** "09:05" */
  | "clock"
  /** "09:05:12" */
  | "clockSeconds"
  /** "just now", "5m ago", "3h ago", "2d ago", then "20 Oct" */
  | "relative";

const DATE = { day: "numeric", month: "short" } as const;
const CLOCK = { hour: "2-digit", minute: "2-digit" } as const;
const YEAR = { year: "numeric" } as const;
const SECOND = { second: "2-digit" } as const;

const FORMATS: Record<Exclude<TimeFormat, "relative">, Intl.DateTimeFormatOptions> = {
  full: { ...DATE, ...YEAR, ...CLOCK },
  short: { ...DATE, ...CLOCK },
  seconds: { ...DATE, ...CLOCK, ...SECOND },
  weekday: { weekday: "short", ...DATE, ...CLOCK },
  weekdayDate: { weekday: "long", day: "numeric", month: "long" },
  date: { ...DATE, ...YEAR },
  day: { day: "numeric", month: "long", ...YEAR },
  monthDay: DATE,
  clock: CLOCK,
  clockSeconds: { ...CLOCK, ...SECOND },
};

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

// Making a formatter takes far longer than using one, and a list can hold
// thousands of times.
const formatters = new Map<string, Intl.DateTimeFormat>();

function write(date: Date, parts: Intl.DateTimeFormatOptions, timeZone?: string): string {
  // What toLocaleString() says; a formatter throws.
  if (Number.isNaN(date.getTime())) return "Invalid Date";
  const options = { ...parts, timeZone };
  const key = JSON.stringify(options);
  let formatter = formatters.get(key);
  if (!formatter) formatters.set(key, (formatter = new Intl.DateTimeFormat("en-GB", options)));
  return formatter.format(date);
}

interface FormatOptions {
  now?: number;
  /** The reader's own zone when left out. */
  timeZone?: string;
}

/** A moment as text. A date from another year always says which year. */
export function formatLocalTime(
  time: string | Date,
  format: TimeFormat = "full",
  { now = Date.now(), timeZone }: FormatOptions = {},
): string {
  const date = new Date(time);
  if (format === "relative") {
    const elapsed = Math.max(0, now - date.getTime());
    if (elapsed < MINUTE) return "just now";
    if (elapsed < HOUR) return `${Math.round(elapsed / MINUTE)}m ago`;
    if (elapsed < DAY) return `${Math.round(elapsed / HOUR)}h ago`;
    if (elapsed < 14 * DAY) return `${Math.round(elapsed / DAY)}d ago`;
    return formatLocalTime(date, "monthDay", { now, timeZone });
  }
  const parts = FORMATS[format];
  const otherYear = parts.day !== undefined && write(date, YEAR, timeZone) !== write(new Date(now), YEAR, timeZone);
  return write(date, otherYear ? { ...parts, ...YEAR } : parts, timeZone);
}
