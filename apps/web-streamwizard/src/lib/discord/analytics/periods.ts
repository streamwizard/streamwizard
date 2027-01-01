const DAY_MS = 86_400_000;

/** How far back the page looks. The key is in the address (`?range=`). */
export const ANALYTICS_RANGES = [
  { key: "7d", label: "7 days", days: 7 },
  { key: "30d", label: "30 days", days: 30 },
  { key: "90d", label: "90 days", days: 90 },
] as const;

export type AnalyticsRange = (typeof ANALYTICS_RANGES)[number];

/** The range in the address, or 30 days for anything else. */
export const analyticsRange = (key: unknown): AnalyticsRange => ANALYTICS_RANGES.find((range) => range.key === key) ?? ANALYTICS_RANGES[1];

/** Today hour by hour, which keeps itself up to date. */
export const TODAY = { key: "today", label: "Today" } as const;
export const ANALYTICS_VIEWS = [TODAY, ...ANALYTICS_RANGES] as const;
export type AnalyticsView = (typeof ANALYTICS_VIEWS)[number];

/** The view in the address, or 30 days for anything else. */
export const analyticsView = (key: unknown): AnalyticsView => (key === TODAY.key ? TODAY : analyticsRange(key));

/** Days are written as "2027-03-01", so they sort and compare as text. */
export const addDays = (day: string, days: number): string => new Date(Date.parse(`${day}T00:00:00Z`) + days * DAY_MS).toISOString().slice(0, 10);

/** Which day it is somewhere. */
export function dayIn(timeZone: string, now: Date): string {
  // The Canadian way to write a date is the one we want.
  return new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" }).format(now);
}

export interface Period {
  /** The first day of the period before this one, which is as long. */
  before: string;
  from: string;
  /** Yesterday, the last whole day. Today is shown too, but isn't over, so it can't be compared. */
  to: string;
  today: string;
}

export function periodOf({ days }: AnalyticsRange, timeZone: string, now = new Date()): Period {
  const today = dayIn(timeZone, now);
  return { before: addDays(today, -2 * days), from: addDays(today, -days), to: addDays(today, -1), today };
}

/** Whether the period before this one was counted. The first day doesn't count: it started somewhere halfway. */
export const hasPeriodBefore = (firstDay: string | null, { before }: Period): boolean => firstDay !== null && firstDay < before;

const written = (options: Intl.DateTimeFormatOptions) => {
  const format = new Intl.DateTimeFormat("en-GB", { ...options, timeZone: "UTC" });
  return (day: string): string => format.format(new Date(`${day}T00:00:00Z`));
};

/** "1 Mar" */
export const shortDay = written({ day: "numeric", month: "short" });
/** "Monday 1 March" */
export const longDay = written({ weekday: "long", day: "numeric", month: "long" });
