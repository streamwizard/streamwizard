"use client";

import { CartesianGrid, Legend, Line, LineChart, Tooltip, XAxis, YAxis } from "recharts";
import type { LiveWindowRow } from "@repo/metrics";
import { AXIS_TICK, CHART_TOOLTIP_STYLE, ChartCard, chartColor, LEGEND_WRAPPER_STYLE } from "@/components/shared/charts/chart-kit";
import { formatTime } from "@/lib/utils";

// The bundle's 10 s windows as a few small line charts. Every series has its
// own dash pattern and a legend label, so none is told apart by colour alone.

const DASHES = ["0", "6 3", "2 3", "8 3 2 3"] as const;

interface Series {
  key: string;
  label: string;
}

function WindowChart({ title, rows, series, step = false, unit }: { title: string; rows: LiveWindowRow[]; series: Series[]; step?: boolean; unit?: string }) {
  const shown = series.filter((s) => rows.some((r) => typeof r[s.key] === "number"));
  return (
    <ChartCard title={title} isEmpty={shown.length === 0} height={200}>
      <LineChart data={rows}>
        <CartesianGrid strokeDasharray="3 3" className="stroke-border" />
        <XAxis dataKey="time" tickFormatter={formatTime} tick={AXIS_TICK} className="fill-muted-foreground" minTickGap={40} />
        <YAxis tick={AXIS_TICK} className="fill-muted-foreground" width={48} unit={unit} />
        <Tooltip contentStyle={CHART_TOOLTIP_STYLE} labelFormatter={(t) => new Date(String(t)).toLocaleTimeString()} />
        <Legend wrapperStyle={LEGEND_WRAPPER_STYLE} />
        {shown.map((s, i) => (
          <Line
            key={s.key}
            dataKey={s.key}
            name={s.label}
            type={step ? "stepAfter" : "monotone"}
            stroke={chartColor(i)}
            strokeDasharray={DASHES[i % DASHES.length]}
            strokeWidth={2}
            dot={false}
            connectNulls={false}
            isAnimationActive={false}
          />
        ))}
      </LineChart>
    </ChartCard>
  );
}

export function IngestCharts({ rows }: { rows: LiveWindowRow[] }) {
  return (
    <>
      <WindowChart
        title="Bitrate (kbps)"
        rows={rows}
        series={[
          { key: "kbps", label: "Received" },
          { key: "target_kbps", label: "Target" },
        ]}
      />
      <WindowChart title="Round trip (ms)" rows={rows} series={[{ key: "rtt_ms", label: "RTT" }]} />
      <WindowChart
        title="Loss and drops (% of packets)"
        rows={rows}
        unit="%"
        series={[
          { key: "loss_pct", label: "Lost" },
          { key: "drop_pct", label: "Dropped" },
        ]}
      />
      <WindowChart
        title="Links"
        rows={rows}
        step
        series={[
          { key: "links_alive", label: "Alive" },
          { key: "links", label: "Total" },
        ]}
      />
    </>
  );
}

export function ObsOutputCharts({ rows }: { rows: LiveWindowRow[] }) {
  return (
    <>
      <WindowChart
        title="Cloud OBS frames per 10 s"
        rows={rows}
        series={[
          { key: "dropped_frames", label: "Dropped (network)" },
          { key: "encode_skipped_frames", label: "Skipped (encoder)" },
          { key: "render_lagged_frames", label: "Lagged (render)" },
          { key: "reconnects", label: "Reconnects" },
        ]}
      />
      <WindowChart
        title="Cloud OBS congestion (0 to 1, worst in 10 s)"
        rows={rows}
        series={[{ key: "congestion_max", label: "Congestion" }]}
      />
    </>
  );
}
