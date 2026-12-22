// The schedule dialog's time field (<input type="datetime-local">) works in
// the admin's own timezone without one: "2026-10-20T09:00". Pure.

import { MAX_SCHEDULE_LEAD_MS } from "@repo/cms";

const pad = (value: number) => String(value).padStart(2, "0");

/** A Date as a datetime-local value, in the browser's timezone. */
export function toLocalInputValue(date: Date): string {
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

/** The suggestion for a new schedule: the top of the hour after next. */
export function defaultScheduleTime(now: Date): Date {
  const next = new Date(now);
  next.setMinutes(0, 0, 0);
  next.setHours(next.getHours() + 2);
  return next;
}

/** The last minute a post can be scheduled for. */
export function latestScheduleTime(now: Date): Date {
  return new Date(now.getTime() + MAX_SCHEDULE_LEAD_MS);
}

export type ScheduleReading = { moment: Date; error: null } | { moment: null; error: string };

const INCOMPLETE = "Fill in a date and time that exist.";
const refuse = (error: string): ScheduleReading => ({ moment: null, error });

/**
 * A datetime-local value back to a moment, or why it can't be one. `current`
 * is when the post goes live now: the hour that repeats in autumn has two
 * moments for one value, so an untouched field keeps the one it came from.
 */
export function readScheduleTime(value: string, now: Date, current: Date | null = null): ScheduleReading {
  if (current && toLocalInputValue(current) === value) return { moment: current, error: null };

  const parts = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})$/.exec(value)?.slice(1).map(Number);
  // Browsers hand over "" for a half-filled field and for a day like 30 February.
  if (!parts) return refuse(INCOMPLETE);
  const [year, month, day, hour, minute] = parts as [number, number, number, number, number];
  if (hour > 23 || minute > 59) return refuse(INCOMPLETE);
  if (value < toLocalInputValue(now)) return refuse("That time has passed. Pick a later one.");

  // Date rolls 30 February over to March, and a skipped hour into the next one.
  const moment = new Date(year, month - 1, day, hour, minute);
  if (moment.getMonth() !== month - 1 || moment.getDate() !== day) return refuse("That date doesn't exist. Pick another one.");
  if (toLocalInputValue(moment) !== value) {
    return refuse(`The clock skips ${value.slice(11)} that night. Pick an earlier or later time.`);
  }
  if (moment > latestScheduleTime(now)) return refuse("That's more than a year away. Check the date.");
  return { moment, error: null };
}
