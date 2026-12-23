import { z } from "zod";
import { formatLocalTime } from "@/lib/local-time";
import { toLocalInputValue } from "@/lib/cms/publish/schedule-time";

// The days on the content calendar. A day is a date without a time or a zone,
// "2026-10-20", because only the browser knows on which one a moment falls.
// Everything that turns a moment into a day runs there. Pure.

export const PERIOD_DAYS = 28;

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
/** The first place on earth where a day starts is 14 hours ahead of UTC, the last one 12 behind. */
const MOST_AHEAD = 14 * HOUR;
const MOST_BEHIND = 12 * HOUR;

const daySchema = z.iso.date().refine((day) => day >= "2000-01-01" && day < "2100-01-01");

/** The first day in the address, or null for "today", which depends on who is looking. */
export function readFrom(value: string | string[] | undefined): string | null {
  return daySchema.safeParse(value).data ?? null;
}

const utcDay = (ms: number) => new Date(ms).toISOString().slice(0, 10);

export function addDays(day: string, days: number): string {
  return utcDay(Date.parse(day) + days * DAY);
}

/** The day a moment falls on, in the zone this runs in. */
export function dayOf(moment: string | Date): string {
  return toLocalInputValue(new Date(moment)).slice(0, 10);
}

/** Every moment that is in the period for someone, in whatever zone they are. */
export function momentsToLoad(from: string | null, now: number): { from: string; to: string } {
  const first = from ?? utcDay(now - MOST_BEHIND);
  const last = from ?? utcDay(now + MOST_AHEAD);
  return {
    from: new Date(Date.parse(first) - MOST_AHEAD).toISOString(),
    to: new Date(Date.parse(last) + PERIOD_DAYS * DAY + MOST_BEHIND).toISOString(),
  };
}

export function calendarHref(from: string, today: string): string {
  return from === today ? "/content/calendar" : `/content/calendar?from=${from}`;
}

/** "Today · Tuesday 20 October". */
export function dayTitle(day: string, today: string): string {
  // A day reads as midnight UTC, so written in UTC it is that same day everywhere.
  const date = formatLocalTime(day, "weekdayDate", { now: Date.parse(today), timeZone: "UTC" });
  if (day === today) return `Today · ${date}`;
  if (day === addDays(today, 1)) return `Tomorrow · ${date}`;
  return day === addDays(today, -1) ? `Yesterday · ${date}` : date;
}

/** "20 Oct 2026 to 16 Nov 2026", the last day included. */
export function periodTitle(first: string): string {
  const date = (day: string) => formatLocalTime(day, "date", { timeZone: "UTC" });
  return `${date(first)} to ${date(addDays(first, PERIOD_DAYS - 1))}`;
}
