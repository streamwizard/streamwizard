"use client";

import { type ReactNode, useState } from "react";
import { Card } from "@repo/ui/components/ui/card";
import type { CountableChannels } from "@/lib/discord/analytics/channels";
import { count, type HourPoint, voiceTime } from "@/lib/discord/analytics/numbers";
import { FULL, ONE_THIRD } from "@/lib/discord/analytics/grid";
import { lastHour } from "@/lib/discord/analytics/today";
import { clock } from "@/lib/discord/analytics/week";
import { cn } from "@/lib/utils";
import { ClockNote } from "./clock-note";
import { HourChart, type HourMetric } from "./hour-chart";
import { NumberCards } from "./number-cards";
import { useLiveToday } from "./today-context";
import { TopChannels } from "./top-channels";

interface TodayViewProps {
  timeZone: string;
  channels: Promise<CountableChannels>;
  members: ReactNode;
}

const NOTHING_BEFORE = { messages: false, voice: false };

/** Today, hour by hour. It changes by itself while somebody looks at it. */
export function TodayView({ timeZone, channels, members }: TodayViewProps) {
  const today = useLiveToday();
  const [picked, setPicked] = useState<HourMetric>("messages");

  return (
    <>
      <Card className={cn("@container gap-5 p-4", FULL)}>
        <NumberCards<HourMetric>
          picked={picked}
          onPick={setPicked}
          cards={[
            { metric: "messages", label: "Messages", value: count(today.now.messages) },
            { metric: "voice_seconds", label: "Time in voice", value: voiceTime(today.now.voice_seconds) },
            { label: "Reactions", value: count(today.now.reactions) },
            ...(today.active === null ? [] : [{ label: "Active members", value: count(today.active) }]),
            { label: "New members", value: count(today.now.joins), extra: today.members === null ? undefined : `${count(today.members)} in total` },
          ]}
        />
        <HourChart points={today.hours} metric={picked} until={lastHour(today.hours, today.day, timeZone)} />
        <HourTable points={today.hours} />
        <ClockNote timeZone={timeZone} />
      </Card>
      <TopChannels channels={[]} names={channels} canCompare={NOTHING_BEFORE} className={ONE_THIRD} />
      {members}
    </>
  );
}

/** The same numbers for who can't see the chart. */
const HourTable = ({ points }: { points: HourPoint[] }) => (
  <div className="sr-only">
    <table>
      <caption>Numbers per hour</caption>
      <thead>
        <tr>
          <th scope="col">Hour</th>
          <th scope="col">Messages</th>
          <th scope="col">Time in voice</th>
        </tr>
      </thead>
      <tbody>
        {points.map(({ hour, messages, voice_seconds }) => (
          <tr key={hour}>
            <th scope="row">{clock(hour)}</th>
            <td>{count(messages)}</td>
            <td>{voiceTime(voice_seconds)}</td>
          </tr>
        ))}
      </tbody>
    </table>
  </div>
);
