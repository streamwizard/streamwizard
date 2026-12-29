import type { AnalyticsDay, AnalyticsHour } from "@repo/supabase/queries/discord/servers/analytics";
import { addDays, type AnalyticsRange, type Period, shortDay } from "./periods";

/** The hours of a day. */
export const HOURS = Array.from({ length: 24 }, (_, hour) => hour);

export type Metric = "messages" | "voice";

export const count = (value: number): string => Math.round(value).toLocaleString("en-US");

/** Time in voice channels, in words: "45 min", "3 h 20 min", "128 h". */
export function voiceTime(seconds: number): string {
  const minutes = Math.round(seconds / 60);
  if (minutes < 60) return `${minutes} min`;
  const hours = Math.floor(minutes / 60);
  return hours >= 10 || minutes % 60 === 0 ? `${count(minutes / 60)} h` : `${hours} h ${minutes % 60} min`;
}

export const metricText = (metric: Metric, value: number): string => (metric === "voice" ? voiceTime(value) : count(value));

// ---------------------------------------------------------------------------
// Days
// ---------------------------------------------------------------------------

export interface DayPoint {
  day: string;
  messages: number;
  voice_seconds: number;
  reactions: number;
  joins: number;
  leaves: number;
  /** How many members did something. Null: they weren't counted one by one. */
  active_members: number | null;
  /** How many members the server had. */
  members: number | null;
  /** They streamed that day. */
  live: boolean;
  /** Whether we know the messages of the day: all of it, a part, or nothing. Today isn't over. */
  counted: "all" | "partly" | "not" | "today";
  /** Only its messages were read back later: nobody counted voice or members. */
  readBack: boolean;
}

/** From this much of a day on it counts as a whole one: a restart of the bot takes a moment. */
const WHOLE_DAY_S = 86_400 * 0.9;

/** One point for every day of the period, also for the days nothing was counted. */
export function dayPoints(rows: readonly AnalyticsDay[], { from, to }: Pick<Period, "from" | "to">): DayPoint[] {
  const byDay = new Map(rows.map((row) => [row.day, row]));
  const points: DayPoint[] = [];
  for (let day = from; day <= to; day = addDays(day, 1)) {
    const row = byDay.get(day);
    const known = (row?.counted_seconds ?? 0) + (row?.read_seconds ?? 0);
    points.push({
      day,
      messages: row?.messages ?? 0,
      voice_seconds: row?.voice_seconds ?? 0,
      reactions: row?.reactions ?? 0,
      joins: row?.joins ?? 0,
      leaves: row?.leaves ?? 0,
      active_members: row?.active_members ?? null,
      members: row?.members ?? null,
      live: (row?.live_seconds ?? 0) + (row?.live_read_seconds ?? 0) > 0,
      counted: known === 0 ? "not" : known < WHOLE_DAY_S ? "partly" : "all",
      readBack: row?.counted_seconds === 0 && known > 0,
    });
  }
  return points;
}

const TOTALS = ["messages", "voice_seconds", "reactions", "joins", "leaves", "left_early", "replies", "files", "thread_messages"] as const;

export type Totals = Record<(typeof TOTALS)[number], number>;

export const totalsOf = (rows: readonly Totals[]): Totals =>
  Object.fromEntries(TOTALS.map((key) => [key, rows.reduce((total, row) => total + row[key], 0)])) as Totals;

/** How many members did something on a usual day. Null when they weren't counted one by one. */
export function usualActive(rows: readonly Pick<AnalyticsDay, "active_members">[]): number | null {
  const counted = rows.flatMap(({ active_members }) => active_members ?? []);
  return counted.length === 0 ? null : counted.reduce((total, active) => total + active, 0) / counted.length;
}

export interface HourPoint {
  hour: number;
  messages: number;
  voice_seconds: number;
}

/** Every hour of one day, also the ones that still have to come. */
export function hourPoints(hours: readonly Pick<AnalyticsHour, "hour" | "messages" | "voice_seconds">[]): HourPoint[] {
  const byHour = new Map(hours.map((row) => [row.hour, row]));
  return HOURS.map((hour) => ({ hour, messages: byHour.get(hour)?.messages ?? 0, voice_seconds: byHour.get(hour)?.voice_seconds ?? 0 }));
}

// ---------------------------------------------------------------------------
// More or less than before
// ---------------------------------------------------------------------------

export interface Change {
  direction: "up" | "down" | "same";
  /** "12% more", "3 times as many" or "about the same". */
  text: string;
}

/** Smaller than this isn't worth a word. */
const SAME_PERCENT = 3;
/** From here on "4 times as many" says more than "300% more". */
const TIMES_PERCENT = 200;

/** Next to the period before. Null when there is nothing to compare with. */
export function changeOf(now: number, before: number | null, { less = "fewer", many = "many" } = {}): Change | null {
  if (before === null || (before === 0 && now === 0)) return null;
  if (before === 0) return { direction: "up", text: "none before" };
  const percent = Math.round(((now - before) / before) * 100);
  if (Math.abs(percent) < SAME_PERCENT) return { direction: "same", text: "about the same" };
  if (percent >= TIMES_PERCENT) return { direction: "up", text: `${count(now / before)} times as ${many}` };
  return percent > 0 ? { direction: "up", text: `${percent}% more` } : { direction: "down", text: `${-percent}% ${less}` };
}

/** The same for time, which is less and not fewer. */
export const TIME_WORDS = { less: "less", many: "much" };

type Busy = Pick<Totals, "messages" | "voice_seconds">;

/** The answer the page starts with. `now` has today in it, `whole` doesn't: a day that isn't over can't be compared. */
export function headline(now: Busy, whole: Busy, before: Busy | null, { days }: AnalyticsRange): string {
  if (now.messages === 0 && now.voice_seconds === 0) return `Nobody wrote or talked in the channels we count in the last ${days} days.`;
  const change = changeOf(whole.messages, before?.messages ?? null);
  if (!change || before?.messages === 0) return `People sent ${count(now.messages)} ${now.messages === 1 ? "message" : "messages"} in the last ${days} days.`;
  if (change.direction === "same") return `Your server is about as busy as the ${days} days before.`;
  return `Your server got ${change.direction === "up" ? "busier" : "quieter"}: ${change.text} messages ${change.text.includes("times") ? "as in" : "than"} the ${days} days before.`;
}

/** The same for today, which isn't over. */
export function todaySentence({ messages, voice_seconds, joins }: Pick<Totals, "messages" | "voice_seconds" | "joins">): string {
  if (messages === 0 && voice_seconds === 0 && joins === 0) return "Nothing happened yet today.";
  return `Today so far: ${count(messages)} ${messages === 1 ? "message" : "messages"}, ${voiceTime(voice_seconds)} in voice and ${count(joins)} new ${joins === 1 ? "member" : "members"}.`;
}

/** What to know about the numbers: the bot wasn't there the whole time. Null when it was. */
export function gapsNote(points: readonly DayPoint[], firstDay: string): string | null {
  // On the first day it started somewhere halfway.
  const gaps = points.filter(({ day, counted }) => day > firstDay && counted !== "all");
  const [first] = gaps;
  if (!first) return null;
  return gaps.length === 1
    ? `We didn't count all of ${shortDay(first.day)}, so there was more than you see here.`
    : `We didn't count all of the time on ${gaps.length} of these days, so there was more than you see here.`;
}

// ---------------------------------------------------------------------------
// With and without a stream
// ---------------------------------------------------------------------------

export interface LiveComparison {
  messages: { live: number; offline: number };
  /** How many people are talking at the same time. Null until that was counted for an hour of both. */
  talking: { live: number; offline: number } | null;
}

/** Less than this says nothing yet. */
const ENOUGH_S = 3600;

/** What happens per hour while they stream and while they don't. Null until there is an hour of both. */
export function compareLive(rows: readonly AnalyticsDay[]): LiveComparison | null {
  const sum = (read: (row: AnalyticsDay) => number) => rows.reduce((total, row) => total + read(row), 0);
  // Of the days that were read back only the messages are known.
  const liveCounted = sum((row) => row.live_seconds);
  const offlineCounted = sum((row) => row.counted_seconds) - liveCounted;
  const live = liveCounted + sum((row) => row.live_read_seconds);
  const offline = offlineCounted + sum((row) => row.read_seconds - row.live_read_seconds);
  if (live < ENOUGH_S || offline < ENOUGH_S) return null;
  const liveMessages = sum((row) => row.live_messages);
  const liveVoice = sum((row) => row.live_voice_seconds);
  return {
    messages: { live: (liveMessages / live) * 3600, offline: ((sum((row) => row.messages) - liveMessages) / offline) * 3600 },
    talking:
      liveCounted < ENOUGH_S || offlineCounted < ENOUGH_S
        ? null
        : { live: liveVoice / liveCounted, offline: (sum((row) => row.voice_seconds) - liveVoice) / offlineCounted },
  };
}

export function liveSentence({ messages: { live, offline } }: LiveComparison): string {
  if (live === 0 && offline === 0) return "Nobody wrote anything, live or not.";
  if (offline === 0) return "People only write while you're live.";
  const times = live / offline;
  if (times >= 1.95) return `While you're live, people write ${times >= 10 ? count(times) : times.toFixed(1).replace(/\.0$/, "")} times as much.`;
  if (times >= 1.1) return `While you're live, people write ${Math.round((times - 1) * 100)}% more.`;
  if (times > 0.9) return "People write as much when you're live as when you're not.";
  return "People write more when you're not live. Your viewers may be in your Twitch chat then.";
}
