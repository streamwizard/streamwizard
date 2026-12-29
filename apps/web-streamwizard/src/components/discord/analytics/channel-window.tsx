"use client";

import { type ReactNode, useState } from "react";
import { Button, Dialog, DialogTrigger, Skeleton } from "@repo/ui";
import { readDiscordChannelDays } from "@/actions/discord/analytics";
import { useActionTransition } from "@/hooks/use-action-transition";
import { count, type Metric, metricText, voiceTime } from "@/lib/discord/analytics/numbers";
import { type AnalyticsRange, longDay } from "@/lib/discord/analytics/periods";
import type { ChannelPoint } from "@/server/discord/analytics/load";
import { DAYS, FlowingLine } from "./flowing-line";
import { MetricToggle } from "./metric-toggle";
import { WindowContent } from "./window-content";

interface ChannelWindowProps {
  guildId: string;
  channelId: string;
  range: AnalyticsRange;
  name: ReactNode;
}

/** The name of a channel, which opens its own numbers. They are only asked for then. */
export function ChannelWindow({ guildId, channelId, range, name }: ChannelWindowProps) {
  const [answer, setAnswer] = useState<{ points: ChannelPoint[] } | { error: string } | null>(null);
  const [, startTransition] = useActionTransition();

  function load() {
    setAnswer(null);
    startTransition(async () => {
      const result = await readDiscordChannelDays({ guildId, channelId, range: range.key });
      setAnswer(result.success ? { points: result.points } : { error: result.error });
    });
  }

  return (
    <Dialog onOpenChange={(open) => open && load()}>
      <DialogTrigger className="focus-visible:ring-ring/50 inline-flex min-h-11 max-w-full items-center rounded-sm text-left underline decoration-dotted underline-offset-4 outline-none hover:decoration-solid focus-visible:ring-[3px] md:min-h-0">
        <span className="truncate">{name}</span>
      </DialogTrigger>
      <WindowContent title={name} description={`The last ${range.days} days in this channel.`}>
        {!answer ? (
          <Skeleton className="h-72" />
        ) : "error" in answer ? (
          <div role="alert" className="space-y-3 text-sm">
            <p>{answer.error}</p>
            <Button variant="outline" size="sm" className="h-11 md:h-8" onClick={load}>
              Try again
            </Button>
          </div>
        ) : (
          <ChannelDays points={answer.points} />
        )}
      </WindowContent>
    </Dialog>
  );
}

const sumOf = (points: ChannelPoint[], metric: Metric): number => points.reduce((total, point) => total + (metric === "voice" ? point.voice_seconds : point.messages), 0);

export function ChannelDays({ points }: { points: ChannelPoint[] }) {
  // A voice channel opens with the time people talked there.
  const [metric, setMetric] = useState<Metric>(sumOf(points, "voice") > 0 && sumOf(points, "messages") === 0 ? "voice" : "messages");
  const bar = metric === "voice" ? "voice_seconds" : "messages";
  const total = sumOf(points, metric);
  const best = points.reduce((most, point) => (point[bar] > most[bar] ? point : most), points[0]!);

  return (
    <div className="min-w-0 space-y-4">
      <MetricToggle value={metric} onChange={setMetric} label="Show for this channel" />
      {total > 0 && (
        <p className="text-sm">
          {`${metricText(metric, total)}${metric === "voice" ? " in voice" : total === 1 ? " message" : " messages"} in total. The busiest day was ${longDay(best.day)}, with ${metricText(metric, best[bar])}.`}
        </p>
      )}
      <FlowingLine
        under={DAYS}
        points={points}
        valueOf={(point) => point[bar]}
        isTime={metric === "voice"}
        label={metric === "voice" ? "Time in voice per day" : "Messages per day"}
        empty={metric === "voice" ? "Nobody talked together here in this time." : "Nobody wrote anything here in this time."}
        details={({ day, messages, voice_seconds }) => (
          <>
            <p className="font-medium">{longDay(day)}</p>
            <p className="text-muted-foreground tabular-nums">{count(messages)} messages</p>
            <p className="text-muted-foreground tabular-nums">{voiceTime(voice_seconds)} in voice</p>
          </>
        )}
      />
      <ul className="sr-only">
        {points.map((point) => (
          <li key={point.day}>
            {longDay(point.day)}: {count(point.messages)} messages, {voiceTime(point.voice_seconds)} in voice
          </li>
        ))}
      </ul>
    </div>
  );
}
