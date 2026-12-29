"use client";

import { type ReactNode, useId } from "react";
import { Area, AreaChart, CartesianGrid, ReferenceArea, ReferenceDot, XAxis, YAxis } from "recharts";
import { ChartContainer, ChartTooltip } from "@repo/ui/components/ui/chart";
import { LIVE_COLOR, timeTicks } from "@/lib/discord/analytics/chart";
import { count, voiceTime } from "@/lib/discord/analytics/numbers";
import { shortDay } from "@/lib/discord/analytics/periods";
import { clock } from "@/lib/discord/analytics/week";
import { HighestLabel, MARGIN, TooltipBox, X_AXIS, Y_AXIS } from "./chart-parts";
import { AreaShape, NoData } from "./no-data";

/** What is under the line: the key of the point, and how it is written. */
interface Under<Key extends string, Value> {
  key: Key;
  text(value: Value): string;
}

export const DAYS: Under<"day", string> = { key: "day", text: shortDay };
export const HOURS: Under<"hour", number> = { key: "hour", text: clock };

interface FlowingLineProps<Key extends string, Value extends string | number, Point extends Record<Key, Value>> {
  points: Point[];
  under: Under<Key, Value>;
  /** Null: nobody counted it, or it still has to come, so there is no line. */
  valueOf(point: Point): number | null;
  isTime: boolean;
  /** For a screen reader. */
  label: string;
  details(point: Point): ReactNode;
  /** For when there is nothing. */
  empty: string;
  /** The days they streamed get a dot at the bottom. */
  liveDays?: string[];
  /** A part without a count is gray, so it doesn't look like nothing happened. */
  uncounted?: { from: string; to: string } | null;
}

/** One flowing line over the days or hours. Point at one, tap it or use the arrow keys for its numbers. */
export function FlowingLine<Key extends string, Value extends string | number, Point extends Record<Key, Value>>({
  points,
  under,
  valueOf,
  isTime,
  label,
  details,
  empty,
  liveDays = [],
  uncounted = null,
}: FlowingLineProps<Key, Value, Point>) {
  const fade = useId();
  const values = points.map(valueOf);
  const most = Math.max(0, ...values.map((value) => value ?? 0));
  if (most === 0) return <NoData shape={<AreaShape from={under.text(points[0]![under.key])} to={under.text(points.at(-1)![under.key])} />}>{empty}</NoData>;

  const text = isTime ? voiceTime : count;
  const ticks = isTime ? timeTicks(most) : undefined;
  const highest = values.indexOf(most);
  // A line needs two points next to each other.
  const isAlone = (index: number) => values[index] !== null && (values[index - 1] ?? null) === null && (values[index + 1] ?? null) === null;

  return (
    <ChartContainer config={{}} className="aspect-auto h-56 w-full grow" role="group" aria-label={label}>
      <AreaChart data={points} margin={MARGIN}>
        <defs>
          <linearGradient id={fade} x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor="var(--chart-1)" stopOpacity={0.35} />
            <stop offset="100%" stopColor="var(--chart-1)" stopOpacity={0.03} />
          </linearGradient>
        </defs>
        {uncounted && <ReferenceArea x1={uncounted.from} x2={uncounted.to} fill="var(--muted)" fillOpacity={0.6} />}
        <CartesianGrid vertical={false} />
        <XAxis {...X_AXIS} dataKey={under.key} tickFormatter={under.text} />
        <YAxis {...Y_AXIS} tickCount={4} ticks={ticks} domain={[0, ticks?.at(-1) ?? "auto"]} tickFormatter={text} />
        <ChartTooltip
          isAnimationActive={false}
          content={({ active, payload }) => {
            const point = active ? (payload[0]?.payload as Point | undefined) : undefined;
            return point ? <TooltipBox>{details(point)}</TooltipBox> : null;
          }}
        />
        <Area
          dataKey={(point: Point) => valueOf(point)}
          type="monotone"
          stroke="var(--chart-1)"
          strokeWidth={2}
          fill={`url(#${fade})`}
          isAnimationActive={false}
          activeDot={{ r: 5, fill: "var(--chart-1)", stroke: "var(--card)", strokeWidth: 2 }}
          dot={({ key, index, cx, cy }) =>
            index === highest || isAlone(index) ? (
              <g key={key}>
                <circle cx={cx} cy={cy} r={5} fill="var(--chart-1)" stroke="var(--card)" strokeWidth={2} />
                {index === highest && <HighestLabel x={Number(cx)} y={Number(cy)} at={highest / points.length} text={text(most)} />}
              </g>
            ) : (
              <g key={key} />
            )
          }
        />
        {liveDays.map((day) => (
          <ReferenceDot key={day} x={day} y={0} r={4} fill={LIVE_COLOR} stroke="var(--card)" strokeWidth={1.5} />
        ))}
      </AreaChart>
    </ChartContainer>
  );
}
