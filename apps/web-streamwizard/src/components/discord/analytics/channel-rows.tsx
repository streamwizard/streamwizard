import type { ReactNode } from "react";
import type { AnalyticsChannel } from "@repo/supabase/queries/discord/servers/analytics";
import type { ShownChannel } from "@/lib/discord/analytics/today";
import { changeOf, type Metric, metricText, TIME_WORDS } from "@/lib/discord/analytics/numbers";
import { BarLine, FreePlaces } from "./bar-list";
import { ChangeText } from "./change-text";

export const valueOf = (channel: AnalyticsChannel, metric: Metric): number => (metric === "voice" ? channel.voice_seconds : channel.messages);
const beforeOf = (channel: AnalyticsChannel, metric: Metric): number => (metric === "voice" ? channel.voice_seconds_before : channel.messages_before);

/** The channels where something happened, the busiest first. */
export const rankChannels = (channels: readonly ShownChannel[], metric: Metric): ShownChannel[] =>
  channels.filter((channel) => valueOf(channel, metric) > 0).sort((a, b) => valueOf(b, metric) - valueOf(a, metric));

interface ChannelRowsProps {
  channels: ShownChannel[];
  metric: Metric;
  /** What the longest bar stands for. */
  most: number;
  canCompare: boolean;
  nameOf(id: string): ReactNode;
  /** Show the places nobody took yet. */
  withPlaces?: boolean;
}

/** A bar for each channel, with its number and what changed. */
export function ChannelRows({ channels, metric, most, canCompare, nameOf, withPlaces = false }: ChannelRowsProps) {
  return (
    <ol className="space-y-1.5">
      {channels.map((channel) => {
        const value = valueOf(channel, metric);
        const change = changeOf(channel.whole[metric], canCompare ? beforeOf(channel, metric) : null, metric === "voice" ? TIME_WORDS : undefined);
        return (
          <BarLine key={channel.channel_id} name={nameOf(channel.channel_id)} value={metricText(metric, value)} part={value / most}>
            <ChangeText change={change} />
          </BarLine>
        );
      })}
      {withPlaces && <FreePlaces taken={channels.length} />}
    </ol>
  );
}
