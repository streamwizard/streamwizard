"use client";

import { Bar, BarChart, CartesianGrid, ReferenceLine, XAxis, YAxis } from "recharts";
import { ChartContainer, ChartTooltip } from "@repo/ui/components/ui/chart";
import { type JoinsPoint, joinsPoints } from "@/lib/discord/analytics/growth";
import { count, type DayPoint } from "@/lib/discord/analytics/numbers";
import { longDay, shortDay } from "@/lib/discord/analytics/periods";
import { Legend, MARGIN, TooltipBox, X_AXIS, Y_AXIS } from "./chart-parts";
import { NoData, UpAndDownShape } from "./no-data";

const JOINED = "var(--chart-1)";
const LEFT = "color-mix(in oklab, var(--muted-foreground) 60%, var(--card))";

/** Who joined goes up, who left goes down. The table of the days has the same numbers. */
export function JoinsLeaves({ points }: { points: DayPoint[] }) {
  if (points.every(({ joins, leaves }) => joins + leaves === 0)) {
    return <NoData shape={<UpAndDownShape from={shortDay(points[0]!.day)} to={shortDay(points.at(-1)!.day)} />}>You see it here when somebody joins or leaves.</NoData>;
  }
  const parts = joinsPoints(points);
  const inWeeks = parts.length < points.length;
  return (
    <div className="flex grow flex-col gap-3">
      <ChartContainer config={{}} className="aspect-auto h-44 w-full grow" role="group" aria-label={`Who joined and left per ${inWeeks ? "week" : "day"}`}>
        <BarChart data={parts} margin={{ ...MARGIN, top: 8 }} stackOffset="sign" barCategoryGap={2}>
          <CartesianGrid vertical={false} />
          <XAxis {...X_AXIS} axisLine={false} dataKey="from" tickFormatter={shortDay} />
          <YAxis {...Y_AXIS} tickCount={4} tickFormatter={(value: number) => count(Math.abs(value))} />
          <ChartTooltip
            cursor={{ fill: "var(--muted)" }}
            isAnimationActive={false}
            content={({ active, payload }) => {
              const point = active ? (payload[0]?.payload as JoinsPoint | undefined) : undefined;
              return point ? (
                <TooltipBox>
                  <p className="font-medium">{inWeeks ? `${shortDay(point.from)} to ${shortDay(point.to)}` : longDay(point.from)}</p>
                  <p className="text-muted-foreground tabular-nums">
                    {count(point.joins)} joined, {count(point.leaves)} left
                  </p>
                </TooltipBox>
              ) : null;
            }}
          />
          <Bar dataKey="joins" stackId="both" fill={JOINED} radius={[3, 3, 0, 0]} maxBarSize={24} isAnimationActive={false} />
          <Bar dataKey={({ leaves }: JoinsPoint) => -leaves} stackId="both" fill={LEFT} radius={[3, 3, 0, 0]} maxBarSize={24} isAnimationActive={false} />
          <ReferenceLine y={0} stroke="var(--border)" />
        </BarChart>
      </ChartContainer>
      <Legend
        items={[
          { label: inWeeks ? "Joined per week" : "Joined", color: JOINED },
          { label: inWeeks ? "Left per week" : "Left", color: LEFT },
        ]}
      />
    </div>
  );
}
