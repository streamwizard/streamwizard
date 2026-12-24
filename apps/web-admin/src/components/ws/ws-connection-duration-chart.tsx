"use client";

import {
  CartesianGrid,
  Legend,
  Line,
  LineChart,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";
import { Card, CardContent, CardHeader, CardTitle } from "@repo/ui";
import type { WsConnectionDurationPoint } from "@repo/metrics";
import {
  AXIS_TICK,
  CHART_TOOLTIP_STYLE,
  ChartBody,
  ChartUnavailable,
  LEGEND_WRAPPER_STYLE,
  meanByTime,
  useMetricsPoll,
} from "@/components/shared/charts/chart-kit";

interface Props {
  /** Null when it couldn't be read. */
  initialData: WsConnectionDurationPoint[] | null;
}

const ROLE_COLORS: Record<string, string> = {
  publisher: "var(--chart-1)",
  subscriber: "var(--chart-2)",
  bot: "var(--chart-3)",
};

export function WsConnectionDurationChart({ initialData }: Props) {
  const { connectionDuration: durations = initialData } = useMetricsPoll("/api/metrics/ws", {
    connectionDuration: initialData,
  });

  if (durations === null) return <ChartUnavailable title="Connection duration" />;

  // In seconds, for readability. Every bot is its own series, so a role can have several.
  const chartData = meanByTime(durations.map(({ time, role, avgMs, count }) => ({ time, series: role, mean: avgMs / 1000, count })));
  const roles = [...new Set(durations.map((d) => d.role))];

  if (durations.length === 0) {
    return (
      <Card>
        <CardHeader>
          <CardTitle className="text-base">Connection duration</CardTitle>
        </CardHeader>
        <CardContent className="flex items-center justify-center py-8 text-muted-foreground text-sm">
          No closed connections in this time range
        </CardContent>
      </Card>
    );
  }

  return (
    <Card>
      <CardHeader>
        <CardTitle className="text-base">
          Avg connection duration (seconds)
        </CardTitle>
      </CardHeader>
      <CardContent>
        <ChartBody isEmpty={false}>
          <LineChart data={chartData}>
            <CartesianGrid strokeDasharray="3 3" className="stroke-border" />
            <XAxis dataKey="time" tick={AXIS_TICK} />
            <YAxis tick={AXIS_TICK} unit="s" />
            <Tooltip
              formatter={(value) => [`${value}s`, ""]}
              contentStyle={CHART_TOOLTIP_STYLE}
            />
            <Legend wrapperStyle={LEGEND_WRAPPER_STYLE} />
            {roles.map((role) => (
              <Line
                key={role}
                type="monotone"
                dataKey={role}
                stroke={ROLE_COLORS[role] ?? "var(--chart-4)"}
                strokeWidth={2}
                dot={false}
              />
            ))}
          </LineChart>
        </ChartBody>
      </CardContent>
    </Card>
  );
}
