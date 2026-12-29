"use client";

import { Bar, BarChart, CartesianGrid, Legend, Line, LineChart, Tooltip, XAxis, YAxis } from "recharts";
import {
  AXIS_TICK,
  CHART_TOOLTIP_STYLE,
  ChartCard,
  ChartUnavailable,
  LEGEND_WRAPPER_STYLE,
  meanByTime,
  rowsByTime,
  stackByTime,
  useMetricsPoll,
  type ChartRow,
} from "@/components/shared/charts/chart-kit";
import { MetricsUnavailable } from "@/components/shared/metrics-unavailable";
import { StatCard } from "@/components/shared/stat-card";
import { ChartGrid, StatGrid } from "@/components/shared/stat-grid";
import { TwitchEndpointTable } from "@/components/twitch/twitch-endpoint-table";
import type { TwitchMetrics } from "@/lib/twitch/twitch-metrics";
import { weightedMean } from "@/lib/weighted-mean";

type Outcome = NonNullable<TwitchMetrics["calls"]>[number]["outcome"];

const OUTCOME_COLORS: Record<Outcome, string> = {
  OK: "var(--chart-2)",
  "Refused (4xx)": "var(--chart-4)",
  "Rate limited (429)": "var(--chart-3)",
  "Twitch error (5xx)": "var(--chart-5)",
  "No answer": "var(--chart-1)",
};

const SHARED_BUCKET = "twitch-app";
const BUCKETS = [
  { tag: SHARED_BUCKET, name: "Shared by all services", color: "var(--chart-2)" },
  { tag: "twitch-client", name: "Streamers' own", color: "var(--chart-4)" },
];

function BucketChart({ title, rows, unit }: { title: string; rows: ChartRow[]; unit?: string }) {
  return (
    <ChartCard title={title} isEmpty={rows.length === 0}>
      <LineChart data={rows}>
        <CartesianGrid strokeDasharray="3 3" className="stroke-border" />
        <XAxis dataKey="time" tick={AXIS_TICK} className="fill-muted-foreground" />
        <YAxis tick={AXIS_TICK} className="fill-muted-foreground" unit={unit} />
        <Tooltip contentStyle={CHART_TOOLTIP_STYLE} />
        <Legend wrapperStyle={LEGEND_WRAPPER_STYLE} />
        {BUCKETS.map(({ tag, name, color }) => (
          <Line key={tag} type="monotone" dataKey={tag} name={name} stroke={color} strokeWidth={2} dot={false} unit={unit} connectNulls />
        ))}
      </LineChart>
    </ChartCard>
  );
}

/** Everything on /twitch. One poll feeds the cards, the charts and the list, for the header's range. */
export function TwitchDashboard({ initialData }: { initialData: TwitchMetrics }) {
  const { calls, latency, rateLimit, endpoints } = useMetricsPoll("/api/metrics/twitch", initialData);

  const count = (points: { count: number }[]) => points.reduce((sum, point) => sum + point.count, 0);
  const total = calls && count(calls);
  const errors = calls && count(calls.filter((point) => point.outcome !== "OK"));
  const avgLatency = weightedMean((latency ?? []).map((point) => ({ mean: point.durationMs, count: point.count })));
  const shared = (rateLimit ?? []).filter((point) => point.bucket === SHARED_BUCKET).map((point) => point.remaining);

  return (
    <>
      {[calls, latency, rateLimit, endpoints].includes(null) && <MetricsUnavailable />}

      <StatGrid cols={4}>
        <StatCard title="Calls" value={total === null ? "—" : total.toLocaleString("en-US")} />
        <StatCard
          title="Errors"
          value={errors === null ? "—" : errors.toLocaleString("en-US")}
          description={total ? `${(((errors ?? 0) / total) * 100).toFixed(1)}% of all calls` : undefined}
          hint="Every call that didn't work. A 4xx is often a streamer who didn't give a permission, or whose login ended."
        />
        <StatCard title="Avg latency" value={avgLatency === null ? "—" : `${Math.round(avgLatency)}ms`} />
        <StatCard
          title="Lowest rate limit"
          value={shared.length === 0 ? "—" : Math.min(...shared).toLocaleString("en-US")}
          description="Points left, shared by all services"
          hint="Twitch gives us 800 points a minute for the calls all services make together. At 0 those calls fail until some points are back."
        />
      </StatGrid>

      {calls === null ? (
        <ChartUnavailable title="Calls to Twitch" />
      ) : (
        <ChartCard title="Calls to Twitch" isEmpty={calls.length === 0}>
          <BarChart data={stackByTime(calls, (point) => point.outcome)}>
            <CartesianGrid strokeDasharray="3 3" className="stroke-border" />
            <XAxis dataKey="time" tick={AXIS_TICK} className="fill-muted-foreground" />
            <YAxis tick={AXIS_TICK} className="fill-muted-foreground" allowDecimals={false} />
            <Tooltip contentStyle={CHART_TOOLTIP_STYLE} />
            <Legend wrapperStyle={LEGEND_WRAPPER_STYLE} />
            {Object.entries(OUTCOME_COLORS).map(([outcome, color]) => (
              <Bar key={outcome} dataKey={outcome} stackId="calls" fill={color} />
            ))}
          </BarChart>
        </ChartCard>
      )}

      <ChartGrid>
        {latency === null ? (
          <ChartUnavailable title="Avg response time" />
        ) : (
          <BucketChart
            title="Avg response time"
            unit="ms"
            rows={meanByTime(latency.map(({ time, bucket, durationMs, count }) => ({ time, series: bucket, mean: durationMs, count })))}
          />
        )}
        {rateLimit === null ? (
          <ChartUnavailable title="Rate limit points left (lowest)" />
        ) : (
          <BucketChart
            title="Rate limit points left (lowest)"
            rows={rowsByTime(rateLimit, (row, point) => {
              row[point.bucket] = point.remaining;
            })}
          />
        )}
      </ChartGrid>

      {endpoints === null ? <ChartUnavailable title="Busiest endpoints" /> : <TwitchEndpointTable endpoints={endpoints} />}
    </>
  );
}
