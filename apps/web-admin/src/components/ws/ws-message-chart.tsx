"use client";

import {
  Bar,
  BarChart,
  CartesianGrid,
  Legend,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";
import type { WsMessagePoint } from "@repo/metrics";
import {
  AXIS_TICK,
  CHART_TOOLTIP_STYLE,
  ChartCard,
  ChartUnavailable,
  LEGEND_WRAPPER_STYLE,
  chartColor,
  stackByTime,
  useMetricsPoll,
} from "@/components/shared/charts/chart-kit";

interface Props {
  /** Null when it couldn't be read. */
  initialData: WsMessagePoint[] | null;
}

const seriesKeyOf = (point: Pick<WsMessagePoint, "role" | "messageType">) =>
  `${point.role}:${point.messageType}`;

export function WsMessageChart({ initialData }: Props) {
  const { messages: points = initialData } = useMetricsPoll("/api/metrics/ws", {
    messages: initialData,
  });

  if (points === null) return <ChartUnavailable title="Messages by role and type" />;

  const chartData = stackByTime(points, seriesKeyOf);
  const seriesKeys = [...new Set(points.map(seriesKeyOf))];

  return (
    <ChartCard title="Messages by role and type" isEmpty={chartData.length === 0}>
      <BarChart data={chartData}>
        <CartesianGrid strokeDasharray="3 3" className="stroke-border" />
        <XAxis
          dataKey="time"
          tick={AXIS_TICK}
          className="fill-muted-foreground"
        />
        <YAxis
          allowDecimals={false}
          tick={AXIS_TICK}
          className="fill-muted-foreground"
        />
        <Tooltip contentStyle={CHART_TOOLTIP_STYLE} />
        <Legend wrapperStyle={LEGEND_WRAPPER_STYLE} />
        {seriesKeys.map((key, i) => (
          <Bar key={key} dataKey={key} stackId="a" fill={chartColor(i)} />
        ))}
      </BarChart>
    </ChartCard>
  );
}
