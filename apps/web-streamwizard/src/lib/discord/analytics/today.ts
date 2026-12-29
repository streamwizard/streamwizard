import type { AnalyticsChannel, AnalyticsDay } from "@repo/supabase/queries/discord/servers/analytics";
import { type DayPoint, dayPoints, type HourPoint, type Metric } from "./numbers";
import { dayIn } from "./periods";

// Today isn't over, so it never counts when the page compares. It is in what the
// page shows: in the totals, the last day of the line, and the channels.

export const todayPoint = (row: AnalyticsDay | null, day: string): DayPoint => ({
  ...dayPoints(row ? [row] : [], { from: day, to: day })[0]!,
  counted: "today",
});

/** A channel with today in its numbers, and what it had on the whole days. */
export interface ShownChannel extends AnalyticsChannel {
  whole: Record<Metric, number>;
}

export function withToday(channels: readonly AnalyticsChannel[], today: readonly AnalyticsChannel[]): ShownChannel[] {
  const known = new Set(channels.map(({ channel_id }) => channel_id));
  const now = new Map(today.map((channel) => [channel.channel_id, channel]));
  const onlyToday = today.filter(({ channel_id }) => !known.has(channel_id)).map((channel) => ({ ...channel, messages: 0, reactions: 0, voice_seconds: 0, messages_before: 0, voice_seconds_before: 0 }));
  return [...channels, ...onlyToday].map((channel) => {
    const more = now.get(channel.channel_id);
    return {
      ...channel,
      messages: channel.messages + (more?.messages ?? 0),
      reactions: channel.reactions + (more?.reactions ?? 0),
      voice_seconds: channel.voice_seconds + (more?.voice_seconds ?? 0),
      whole: { messages: channel.messages, voice: channel.voice_seconds },
    };
  });
}

/** The hour it is now on the clock of the server, or a later one that already has numbers. After midnight the day is whole. */
export function lastHour(hours: readonly HourPoint[], day: string, timeZone: string, now = new Date()): number {
  if (dayIn(timeZone, now) > day) return 23;
  const hour = Number(new Intl.DateTimeFormat("en-GB", { timeZone, hour: "2-digit", hourCycle: "h23" }).format(now));
  return Math.max(hour, ...hours.filter(({ messages, voice_seconds }) => messages + voice_seconds > 0).map((point) => point.hour));
}
