import type { AnalyticsChannel, AnalyticsStream } from "@repo/supabase/queries/discord/servers/analytics";
import { changeOf, count, type DayPoint, type Totals } from "./numbers";
import { addDays, longDay } from "./periods";
import { WEEKDAYS } from "./week";

// What stands out in a period, in sentences: the page says it, so nobody has to
// find it in a chart. A sentence only comes when there is enough to say it.

export interface Insight {
  key: string;
  /** What comes before and after the name of the channel, when it is about one. */
  text: string;
  channelId?: string;
  after?: string;
}

const messages = (amount: number): string => `${count(amount)} ${amount === 1 ? "message" : "messages"}`;
const sumOf = (values: readonly number[]): number => values.reduce((total, value) => total + value, 0);

/** "half", "1 in 4" or "62%": what people say out loud. */
export function shareText(part: number, whole: number): string {
  const percent = Math.round((part / whole) * 100);
  if (percent >= 48 && percent <= 52) return "half";
  const one = Math.round(whole / part);
  // Only when it is close to that.
  return percent <= 35 && Math.abs(100 / one - percent) <= 1.5 ? `1 in ${one}` : `${percent}%`;
}

function busiestDay(points: readonly DayPoint[]): Insight | null {
  const best = points.reduce<DayPoint | null>((most, point) => (point.messages > (most?.messages ?? 0) ? point : most), null);
  if (!best || points.filter((point) => point.messages > 0).length < 3) return null;
  return { key: "day", text: `Your busiest day was ${longDay(best.day)}, with ${messages(best.messages)}.${best.live ? " You were live that day." : ""}` };
}

/** Each weekday has to be there twice, or one busy evening would make it the best one. */
const WEEKDAY_MIN = 2;

function busiestWeekday(points: readonly DayPoint[]): Insight | null {
  const byWeekday = WEEKDAYS.map((name, index) => {
    const days = points.filter(({ day, counted }) => counted === "all" && (new Date(`${day}T00:00:00Z`).getUTCDay() + 6) % 7 === index);
    return { name, days: days.length, usual: sumOf(days.map((day) => day.messages)) / (days.length || 1) };
  });
  if (byWeekday.some(({ days }) => days < WEEKDAY_MIN)) return null;
  const [best, second] = byWeekday.toSorted((a, b) => b.usual - a.usual);
  if (!best || !second || best.usual < 1 || best.usual < second.usual * 1.1) return null;
  return { key: "weekday", text: `${best.name} is usually your busiest day, with about ${messages(Math.round(best.usual))}.` };
}

/** Fewer messages than this more or less is chance. */
const MOVED_MIN = 20;

/** The channel that changed most in one direction. */
function moved(channels: readonly AnalyticsChannel[], direction: "up" | "down"): Insight | null {
  const by = (channel: AnalyticsChannel) => (channel.messages - channel.messages_before) * (direction === "up" ? 1 : -1);
  const [most] = channels.toSorted((a, b) => by(b) - by(a));
  if (!most || by(most) < MOVED_MIN) return null;
  const change = changeOf(most.messages, most.messages_before);
  if (change?.direction !== direction) return null;
  const text = most.messages_before === 0 ? `${messages(most.messages)}, and none in the period before` : `${change.text} messages`;
  return { key: direction, text: direction === "up" ? "Growing: " : "Getting quieter: ", channelId: most.channel_id, after: ` has ${text}.` };
}

/** From this part on it is worth a sentence. */
const BIG_PART = 0.4;

function oneBigChannel(channels: readonly AnalyticsChannel[]): Insight | null {
  const total = sumOf(channels.map((channel) => channel.messages));
  const [first] = channels.toSorted((a, b) => b.messages - a.messages);
  if (!first || channels.length < 3 || total < MOVED_MIN || first.messages / total < BIG_PART) return null;
  const share = shareText(first.messages, total);
  return { key: "one-channel", text: `${share === "half" ? "Half" : share} of all messages are in `, channelId: first.channel_id, after: "." };
}

const HOUR_MS = 3_600_000;

/** The stream during which people wrote most per hour. A short one says nothing. */
function bestStream(streams: readonly AnalyticsStream[], points: readonly DayPoint[]): Insight | null {
  const first = points[0]?.day ?? "";
  const last = addDays(points.at(-1)?.day ?? "1970-01-01", 1);
  const rated = streams
    .filter(({ started_at }) => started_at.slice(0, 10) >= first && started_at.slice(0, 10) <= last)
    .map((stream) => ({ stream, hours: (Date.parse(stream.ended_at) - Date.parse(stream.started_at)) / HOUR_MS }))
    .filter(({ hours, stream }) => hours >= 0.5 && stream.messages > 0)
    .map(({ stream, hours }) => ({ stream, perHour: stream.messages / hours }));
  if (rated.length < 2) return null;
  const { stream, perHour } = rated.reduce((best, one) => (one.perHour > best.perHour ? one : best));
  return { key: "stream", text: `People wrote most during your stream "${stream.title || "without a title"}": ${count(perHour)} messages an hour.` };
}

function answers({ messages: all, replies }: Totals): Insight | null {
  if (all < MOVED_MIN || replies === 0) return null;
  const share = shareText(replies, all);
  return { key: "replies", text: share.startsWith("1 in") ? `${share} messages is an answer to somebody.` : `${share === "half" ? "Half" : share} of the messages are answers to somebody.` };
}

interface InsightFacts {
  points: readonly DayPoint[];
  now: Totals;
  /** Null: there is nothing to compare with. */
  before: Totals | null;
  channels: readonly AnalyticsChannel[];
  streams: readonly AnalyticsStream[];
}

export function insightsOf({ points, now, before, channels, streams }: InsightFacts): Insight[] {
  const all = [
    busiestDay(points),
    busiestWeekday(points),
    before && moved(channels, "up"),
    before && moved(channels, "down"),
    oneBigChannel(channels),
    bestStream(streams, points),
    answers(now),
  ];
  return all.filter((insight) => insight !== null);
}
