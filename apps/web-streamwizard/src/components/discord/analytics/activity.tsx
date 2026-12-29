"use client";

import { useState } from "react";
import { Card } from "@repo/ui/components/ui/card";
import type { DayMetric } from "@/lib/discord/analytics/chart";
import { changeOf, count, type DayPoint, TIME_WORDS, type Totals, totalsOf, voiceTime } from "@/lib/discord/analytics/numbers";
import { todayPoint } from "@/lib/discord/analytics/today";
import { cn } from "@/lib/utils";
import { DayChart } from "./day-chart";
import { NumberCards } from "./number-cards";
import { useLiveToday } from "./today-context";

interface ActivityProps {
  /** How much of the grid it takes. */
  className?: string;
  /** The whole days, and what they add up to. Today is added here. */
  points: DayPoint[];
  whole: Totals;
  before: Totals | null;
  /** The same for voice and members, which nobody counted on days that were read back. */
  countedBefore: Totals | null;
  /** From when voice and members count, when that is a day in this period. */
  since: string | null;
  /** How many members did something on a usual day, and before. Null: they weren't counted one by one on a whole day. */
  active: { now: number; before: number | null } | null;
}

/** The big numbers of the period, and the days of the one that is picked. */
export function Activity({ points, whole, before, countedBefore, since, active, className }: ActivityProps) {
  const [picked, setPicked] = useState<DayMetric>("messages");
  const today = useLiveToday();
  const now = totalsOf([whole, today.now]);
  // Until a whole day was counted, today is all there is.
  const shownActive = active ?? (today.active === null ? null : { now: today.active, before: null });
  const from = since === null ? undefined : `since ${since}`;
  return (
    <Card className={cn("@container gap-5 p-4", className)}>
      <NumberCards<DayMetric>
        picked={picked}
        onPick={setPicked}
        cards={[
          { metric: "messages", label: "Messages", value: count(now.messages), change: changeOf(whole.messages, before?.messages ?? null) },
          {
            metric: "voice_seconds",
            label: "Time in voice",
            value: voiceTime(now.voice_seconds),
            change: changeOf(whole.voice_seconds, countedBefore?.voice_seconds ?? null, TIME_WORDS),
            extra: from,
          },
          {
            metric: "reactions",
            label: "Reactions",
            value: count(now.reactions),
            change: changeOf(whole.reactions, before?.reactions ?? null),
          },
          ...(shownActive
            ? [
                {
                  metric: "active_members" as const,
                  label: "Active per day",
                  value: count(shownActive.now),
                  change: changeOf(shownActive.now, shownActive.before),
                  extra: active ? undefined : "today",
                },
              ]
            : []),
          {
            metric: "joins",
            label: "New members",
            value: count(now.joins),
            change: changeOf(whole.joins, countedBefore?.joins ?? null),
            extra: from,
          },
        ]}
      />
      <DayChart points={[...points, todayPoint(today.row, today.day)]} metric={picked} />
    </Card>
  );
}
