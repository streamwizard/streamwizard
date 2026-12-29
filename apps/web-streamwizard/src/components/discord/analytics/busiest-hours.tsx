"use client";

import { type KeyboardEvent, useState } from "react";
import type { AnalyticsHour } from "@repo/supabase/queries/discord/servers/analytics";
import { HOURS, type Metric } from "@/lib/discord/analytics/numbers";
import { busiestMoments, type Moment, momentText, scaleText, scaleTop, usualText, weekMoments, WEEKDAYS } from "@/lib/discord/analytics/week";
import { cn } from "@/lib/utils";
import { ClockNote } from "./clock-note";
import { MetricToggle } from "./metric-toggle";
import { NoData } from "./no-data";
import { Panel } from "./panel";

/** On a phone, instead of the grid. */
const TOP = 5;

/** From nothing to the busiest. The first step is close to nothing, so a quiet hour looks quiet. */
const COLORS = ["var(--muted)", "color-mix(in oklab, var(--chart-1) 30%, var(--muted))", "var(--chart-ramp-1)", "var(--chart-ramp-2)", "var(--chart-ramp-3)", "var(--chart-ramp-5)"];

interface BusiestHoursProps {
  hours: AnalyticsHour[];
  /** From when voice counts, when that is a day in this period. */
  since: string | null;
  timeZone: string;
  /** How much of the grid it takes. */
  className?: string;
}

/** When people are there: every hour of the week, the busy ones stronger. */
export function BusiestHours({ hours, since, timeZone, className }: BusiestHoursProps) {
  const [metric, setMetric] = useState<Metric>("messages");
  const moments = weekMoments(hours, metric);
  const top = busiestMoments(moments, TOP);
  const [best] = top;

  return (
    <Panel id="busiest-hours" title="Busiest hours" action={<MetricToggle value={metric} onChange={setMetric} label="Show the busiest hours for" />} className={className}>
      {best ? (
        <>
          <p className="text-sm">
            Your busiest hour is <strong className="font-medium">{momentText(best)}</strong>, with {usualText(metric, best.value)}.
          </p>
          <ol className="divide-y text-sm @2xl:hidden">
            {top.slice(1).map((moment) => (
              <li key={momentText(moment)} className="flex flex-wrap justify-between gap-x-3 py-2">
                <span>{momentText(moment)}</span>
                <span className="text-muted-foreground tabular-nums">{usualText(metric, moment.value)}</span>
              </li>
            ))}
          </ol>
          <WeekGrid moments={moments} metric={metric} timeZone={timeZone} />
          <div className="@2xl:hidden">
            <ClockNote timeZone={timeZone} />
          </div>
        </>
      ) : (
        <NoData shape={<WeekShape />}>{metric === "voice" ? "Nobody talked together in a voice channel in this time." : "Nobody wrote anything in this time."}</NoData>
      )}
      {metric === "voice" && since && <p className="text-muted-foreground text-sm">Time in voice counts since {since}.</p>}
    </Panel>
  );
}

const WeekShape = () => (
  <div className="space-y-0.5">
    {WEEKDAYS.map((name) => (
      <div key={name} className="flex h-6 items-center gap-0.5">
        <span className="text-muted-foreground w-12 shrink-0 text-xs">{name.slice(0, 3)}</span>
        {HOURS.map((hour) => (
          <div key={hour} className="bg-muted h-full grow rounded-sm" />
        ))}
      </div>
    ))}
  </div>
);

interface WeekGridProps {
  moments: Map<string, Moment>;
  metric: Metric;
  timeZone: string;
}

type Place = Pick<Moment, "weekday" | "hour">;

/** Where an arrow key goes: a day up or down, an hour left or right. */
const STEPS: Record<string, Place> = {
  ArrowUp: { weekday: -1, hour: 0 },
  ArrowDown: { weekday: 1, hour: 0 },
  ArrowLeft: { weekday: 0, hour: -1 },
  ArrowRight: { weekday: 0, hour: 1 },
};

const between = (value: number, least: number, most: number): number => Math.min(Math.max(value, least), most);

/** Every hour of the week. Point at one, tap it or use the arrow keys for its number. */
function WeekGrid({ moments, metric, timeZone }: WeekGridProps) {
  const [shown, setShown] = useState<Place | null>(null);
  const textOf = ({ weekday, hour }: Place): string => {
    const moment = moments.get(`${weekday}-${hour}`);
    return moment ? usualText(metric, moment.value) : "not counted yet";
  };

  function move(event: KeyboardEvent) {
    const step = STEPS[event.key];
    if (!step) return;
    event.preventDefault();
    setShown((at) => (at ? { weekday: between(at.weekday + step.weekday, 1, 7), hour: between(at.hour + step.hour, 0, 23) } : { weekday: 1, hour: 0 }));
  }

  return (
    <div className="hidden space-y-3 @2xl:block" onMouseLeave={() => setShown(null)}>
      <table
        tabIndex={0}
        onKeyDown={move}
        onBlur={() => setShown(null)}
        className="focus-visible:ring-ring/50 w-full table-fixed border-separate border-spacing-0.5 rounded-md outline-none focus-visible:ring-[3px]"
      >
        <caption className="sr-only">{metric === "voice" ? "How many people talk" : "How many messages there are"} in each hour of the week</caption>
        <thead>
          <tr>
            <th className="w-12" />
            {HOURS.map((hour) => (
              <th key={hour} scope="col" className="text-muted-foreground text-left text-xs font-normal tabular-nums">
                <span className="sr-only">{hour}:00</span>
                {hour % 3 === 0 && <span aria-hidden>{hour}</span>}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {WEEKDAYS.map((name, index) => (
            <tr key={name}>
              <th scope="row" className="text-muted-foreground text-left text-xs font-normal">
                <span className="sr-only">{name}</span>
                <span aria-hidden>{name.slice(0, 3)}</span>
              </th>
              {HOURS.map((hour) => {
                const place = { weekday: index + 1, hour };
                const moment = moments.get(`${place.weekday}-${hour}`);
                const isShown = shown?.weekday === place.weekday && shown.hour === hour;
                return (
                  <td
                    key={hour}
                    onMouseEnter={() => setShown(place)}
                    onClick={() => setShown(place)}
                    className={cn("h-6 rounded-sm", isShown && "outline-foreground outline-2")}
                    style={moment ? { background: COLORS[moment.level] } : { border: "1px dashed var(--border)" }}
                  >
                    <span className="sr-only">{textOf(place)}</span>
                  </td>
                );
              })}
            </tr>
          ))}
        </tbody>
      </table>
      <div className="flex flex-wrap items-center justify-between gap-3 text-xs">
        {shown ? (
          <p aria-live="polite" className="tabular-nums">
            {momentText(shown)}: <span className="font-medium">{textOf(shown)}</span>
          </p>
        ) : (
          <ClockNote timeZone={timeZone}>Point at an hour to see its number.</ClockNote>
        )}
        <p className="text-muted-foreground flex items-center gap-1 tabular-nums">
          <span className="sr-only">The colors go from</span>0
          {COLORS.map((color) => (
            <span key={color} aria-hidden className="size-3 rounded-sm" style={{ background: color }} />
          ))}
          <span className="sr-only">to</span>
          {scaleText(metric, scaleTop(moments.values(), metric))}
        </p>
      </div>
    </div>
  );
}
