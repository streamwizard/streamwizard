import {
  emptyWorkingHours,
  hasWorkingHours,
  WORKING_DAYS,
  WORKING_RANGES_PER_DAY,
  type WorkingDay,
  type WorkingHours,
  workingHoursIssues,
} from "@repo/supabase/queries/tickets/hours";

// When the team is there, the way a streamer fills it in: from 20:00 to 02:00
// is one line, on the day it starts. The bot reads each day by itself, so what
// goes past midnight is stored in two pieces.

export type TeamTime = { start: string; end: string };
export type TeamDays = Record<WorkingDay, TeamTime[]>;

export const DAY_NAMES: Record<WorkingDay, string> = {
  mon: "Monday",
  tue: "Tuesday",
  wed: "Wednesday",
  thu: "Thursday",
  fri: "Friday",
  sat: "Saturday",
  sun: "Sunday",
};

const MIDNIGHT = "00:00";
/** How the end of a day is stored. A time field can't show it. */
const END_OF_DAY = "24:00";

/** What a day starts with when somebody adds it. */
export const FIRST_TIMES: TeamTime = { start: "18:00", end: "22:00" };

const everyDay = (range: (day: WorkingDay, next: WorkingDay) => TeamTime[]): TeamDays =>
  Object.fromEntries(WORKING_DAYS.map((day, index) => [day, range(day, WORKING_DAYS[(index + 1) % WORKING_DAYS.length] ?? "mon")])) as TeamDays;

export const NO_DAYS: TeamDays = everyDay(() => []);
export const FIRST_DAYS: TeamDays = everyDay(() => [FIRST_TIMES]);

const byStart = (a: TeamTime, b: TeamTime) => a.start.localeCompare(b.start);
const endsWithTheDay = ({ end }: TeamTime) => end === END_OF_DAY;

export function toStoredHours(timeZone: string, days: TeamDays): { timezone: string; days: TeamDays } {
  const hours = emptyWorkingHours(timeZone);
  WORKING_DAYS.forEach((day, index) => {
    const next = WORKING_DAYS[(index + 1) % WORKING_DAYS.length] ?? "mon";
    for (const { start, end } of days[day]) {
      const goesOn = end !== MIDNIGHT && end < start;
      hours.days[day].push({ start, end: goesOn || end === MIDNIGHT ? END_OF_DAY : end });
      if (goesOn) hours.days[next].push({ start: MIDNIGHT, end });
    }
  });
  for (const day of WORKING_DAYS) hours.days[day].sort(byStart);
  return hours;
}

/** Two pieces around midnight become one line again, unless together they'd be longer than a day. */
export function fromStoredHours({ days }: WorkingHours): TeamDays {
  const joins = (evening: TeamTime | undefined, morning: TeamTime | undefined): boolean =>
    evening !== undefined && morning !== undefined && endsWithTheDay(evening) && morning.start === MIDNIGHT && morning.end < evening.start;
  return everyDay((day, next) => {
    const previous = WORKING_DAYS[(WORKING_DAYS.indexOf(day) + WORKING_DAYS.length - 1) % WORKING_DAYS.length] ?? "mon";
    return days[day]
      .filter((range, index) => index > 0 || !joins(days[previous].at(-1), range))
      .map((range) => {
        const morning = days[next][0];
        if (morning && joins(range, morning)) return { start: range.start, end: morning.end };
        return endsWithTheDay(range) ? { start: range.start, end: MIDNIGHT } : range;
      });
  });
}

/** Why these can't be saved, or null. The times themselves are good by then. */
export function hoursProblem(timeZone: string, days: TeamDays): string | null {
  const stored = toStoredHours(timeZone, days);
  if (!hasWorkingHours(stored)) return "Add hours on at least one day, or switch this off.";
  for (const day of WORKING_DAYS) {
    const ranges = stored.days[day];
    if (ranges.length > WORKING_RANGES_PER_DAY) {
      return `${DAY_NAMES[day]} has more than ${WORKING_RANGES_PER_DAY} times, counting what goes on after midnight. Take one out.`;
    }
    if (workingHoursIssues({ timezone: timeZone, days: { ...NO_DAYS, [day]: ranges } }).length > 0) {
      return `Two times on ${DAY_NAMES[day]} overlap. Change one of them.`;
    }
  }
  return null;
}

const list = new Intl.ListFormat("en");

/** "on Monday, Tuesday, and Friday", or "every day". */
export function daysInWords(days: TeamDays): string {
  const open = WORKING_DAYS.filter((day) => days[day].length > 0);
  return open.length === WORKING_DAYS.length ? "every day" : `on ${list.format(open.map((day) => DAY_NAMES[day]))}`;
}

export const sameEveryDay = (days: TeamDays): boolean => new Set(WORKING_DAYS.map((day) => JSON.stringify(days[day]))).size === 1;
