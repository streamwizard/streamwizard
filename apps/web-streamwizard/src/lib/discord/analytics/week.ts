import type { AnalyticsHour } from "@repo/supabase/queries/discord/servers/analytics";
import type { Metric } from "./numbers";

// The hours of a week. A weekday is 1 for Monday to 7 for Sunday.

export const WEEKDAYS = ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"] as const;

export interface Moment {
  weekday: number;
  hour: number;
  /** What usually happens in that hour: messages, or how many people are talking. */
  value: number;
  /** 0 for nothing, then 1 to 5: how far up the scale it is. */
  level: number;
}

/** Less than half an hour of counting says nothing about an hour. */
const ENOUGH_S = 1800;
const LEVELS = 5;
/** Where the scale ends at least, so the one message of a quiet server doesn't look like a crowd. */
const LEAST_TOP: Record<Metric, number> = { messages: 5, voice: 2 };

/** What the strongest color stands for. */
export const scaleTop = (values: Iterable<Pick<Moment, "value">>, metric: Metric): number => Math.max(LEAST_TOP[metric], ...[...values].map(({ value }) => value));


/** The hours that were counted, by "weekday-hour". Per hour of counting, so a day the bot was off doesn't make it a quiet one. */
export function weekMoments(hours: readonly AnalyticsHour[], metric: Metric): Map<string, Moment> {
  const values = hours
    // Hours that were read back say nothing about voice.
    .map((row) => ({ ...row, known: row.counted_seconds + (metric === "voice" ? 0 : row.read_seconds) }))
    .filter(({ known }) => known >= ENOUGH_S)
    .map(({ weekday, hour, messages, voice_seconds, known }) => ({
      weekday,
      hour,
      value: metric === "voice" ? voice_seconds / known : (messages / known) * 3600,
    }));
  const top = scaleTop(values, metric);
  return new Map(
    values.map((moment) => [
      `${moment.weekday}-${moment.hour}`,
      { ...moment, level: moment.value === 0 ? 0 : Math.max(1, Math.ceil((moment.value / top) * LEVELS)) },
    ]),
  );
}

/** The busiest hours, the busiest first. */
export const busiestMoments = (moments: ReadonlyMap<string, Moment>, amount: number): Moment[] =>
  [...moments.values()]
    .filter(({ value }) => value > 0)
    .sort((a, b) => b.value - a.value || a.weekday - b.weekday || a.hour - b.hour)
    .slice(0, amount);

/** "09:00" */
export const clock = (hour: number): string => `${String(hour % 24).padStart(2, "0")}:00`;

/** "Friday 20:00 to 21:00" */
export const momentText = ({ weekday, hour }: Pick<Moment, "weekday" | "hour">): string => `${WEEKDAYS[weekday - 1]} ${clock(hour)} to ${clock(hour + 1)}`;

const oneDecimal = (value: number): string => value.toFixed(value < 10 ? 1 : 0).replace(/\.0$/, "");

/** "14 messages an hour", for the end of the scale. */
export const scaleText = (metric: Metric, top: number): string => `${oneDecimal(top)} ${metric === "voice" ? "people talking" : "messages an hour"}`;

/** "about 45 messages" or "about 3.5 people talking" */
export function usualText(metric: Metric, value: number): string {
  if (value === 0) return metric === "voice" ? "nobody talking" : "no messages";
  if (value < 0.1) return metric === "voice" ? "almost nobody talking" : "almost no messages";
  const amount = oneDecimal(value);
  return metric === "voice" ? `about ${amount} ${amount === "1" ? "person" : "people"} talking` : `about ${amount} ${amount === "1" ? "message" : "messages"}`;
}
