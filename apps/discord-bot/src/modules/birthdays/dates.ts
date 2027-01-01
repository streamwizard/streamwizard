import type { BirthdayDate } from "@repo/supabase/queries/discord/servers/birthdays";

// Days without a year, and which day it is somewhere else.

export const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"] as const;

/** In a year with a 29 February, so that is a birthday too. */
const LEAP_YEAR = 2028;
export const daysIn = (month: number, year = LEAP_YEAR): number => new Date(Date.UTC(year, month, 0)).getUTCDate();

/** "3 May" */
export const dateInWords = ({ month, day }: BirthdayDate): string => `${day} ${MONTHS[month - 1]}`;

/** What somebody typed as the day of this month: "3", " 03 " or "3rd". Null when that month doesn't have it. */
export function readDay(typed: string, month: number): number | null {
  const [, digits] = /^\s*(\d{1,2})\s*(?:st|nd|rd|th|\.)?\s*$/i.exec(typed) ?? [];
  const day = Number(digits);
  return digits && day >= 1 && day <= daysIn(month) ? day : null;
}

/** The day it is at a moment on the clock of a time zone, like "2027-05-03". One of these can be used for a lot of moments. */
export function dayInZone(timeZone: string): (at: Date) => string {
  // Canada writes a date the way we want it.
  const format = new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" });
  return (at) => format.format(at);
}

export function readDate(day: string): BirthdayDate & { year: number } {
  const [year = 0, month = 0, date = 0] = day.split("-").map(Number);
  return { year, month, day: date };
}

/** How many whole years ago a day was, when today is a day to say so. Null on every other day. 29 February is on the 28th in a year without one. */
export function yearsToday(since: string, today: string): number | null {
  const [from, now] = [readDate(since), readDate(today)];
  const day = Math.min(from.day, daysIn(from.month, now.year));
  const years = now.year - from.year;
  return years > 0 && from.month === now.month && day === now.day ? years : null;
}
