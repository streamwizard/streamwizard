"use client";

import { createContext, type ReactNode, use } from "react";
import { useToday } from "@/hooks/discord/use-today";
import { headline, type Totals, todaySentence, totalsOf } from "@/lib/discord/analytics/numbers";
import type { AnalyticsRange } from "@/lib/discord/analytics/periods";
import type { TodayAnalytics } from "@/server/discord/analytics/load";

const TodayContext = createContext<TodayAnalytics | null>(null);

/** Today's numbers for everything inside. They change by themselves while the page is open. */
export function TodayProvider({ guildId, fromPage, children }: { guildId: string; fromPage: TodayAnalytics; children: ReactNode }) {
  return <TodayContext value={useToday(guildId, fromPage)}>{children}</TodayContext>;
}

export function useLiveToday(): TodayAnalytics {
  const today = use(TodayContext);
  if (!today) throw new Error("useLiveToday needs a TodayProvider");
  return today;
}

interface HeadlineProps {
  /** The whole days of the period. */
  whole: Totals;
  before: Totals | null;
  range: AnalyticsRange;
  /** What to know before believing the numbers. */
  notes: string[];
}

/** The answer the page starts with, and under it what today has so far. */
export function Headline({ whole, before, range, notes }: HeadlineProps) {
  const { now } = useLiveToday();
  return <Lead text={headline(totalsOf([whole, now]), whole, before, range)} more={[todaySentence(now), ...notes].join(" ")} />;
}

export function TodayHeadline() {
  return <Lead text={todaySentence(useLiveToday().now)} more="This changes by itself within seconds. Time in voice is added once a minute." />;
}

const Lead = ({ text, more }: { text: string; more: string }) => (
  <div className="space-y-1">
    <p>{text}</p>
    <p className="text-muted-foreground max-w-3xl text-sm tabular-nums">{more}</p>
  </div>
);
