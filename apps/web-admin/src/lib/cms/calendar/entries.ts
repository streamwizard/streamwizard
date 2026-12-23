import type { ContentType } from "@repo/cms";
import { addDays, dayOf, PERIOD_DAYS } from "./period";

// The lines on the content calendar, and which day each one is on. Pure.

export type CalendarKind =
  /** Goes live for the first time. */
  | "scheduled"
  /** A live post that will be updated. */
  | "planned"
  /** Went live for the first time. */
  | "live"
  /** Another version of a live post went on the site. */
  | "updated"
  /** Should have gone live, and didn't. */
  | "failed";

export interface CalendarEntry {
  /** The post's id. */
  id: string;
  type: ContentType;
  title: string;
  kind: CalendarKind;
  at: string;
  /** How long a scheduled post or a planned update is over its time, null while it isn't. */
  lateMinutes: number | null;
  /** Why it failed. */
  reason: string | null;
}

export interface CalendarDay {
  day: string;
  entries: CalendarEntry[];
}

/**
 * The days of the period that starts at `first` with something on them, and
 * today when it is one of them. Uses the zone this runs in, so the browser has
 * to do it. Of the updates of one post on one day, only the last one is left.
 */
export function calendarDays(entries: readonly CalendarEntry[], first: string, today: string): CalendarDay[] {
  const end = addDays(first, PERIOD_DAYS);
  const inPeriod = (day: string) => day >= first && day < end;
  const lines = new Map<string, Map<string, CalendarEntry>>();
  if (inPeriod(today)) lines.set(today, new Map());

  const byTime = [...entries].sort((a, b) => Date.parse(a.at) - Date.parse(b.at) || a.title.localeCompare(b.title));
  for (const entry of byTime) {
    const day = dayOf(entry.at);
    if (!inPeriod(day)) continue;
    const onDay = lines.get(day) ?? new Map<string, CalendarEntry>();
    const key = `${entry.kind} ${entry.id}`;
    // Out first, so a later update also goes to its own place in the order.
    onDay.delete(key);
    lines.set(day, onDay.set(key, entry));
  }
  return [...lines]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([day, onDay]) => ({ day, entries: [...onDay.values()] }));
}
