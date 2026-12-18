"use client";

import { CartesianGrid, Legend, Line, LineChart, ReferenceArea, ReferenceLine, Tooltip, XAxis, YAxis } from "recharts";
import type { LiveWindowRow } from "@repo/metrics";
import { AXIS_TICK, CHART_TOOLTIP_STYLE, ChartCard, chartColor, LEGEND_WRAPPER_STYLE } from "@/components/shared/charts/chart-kit";
import { withGaps } from "@/lib/live-diagnostics/chart-gaps";
import type { FeedPeriod, SwitchMark } from "@/lib/live-diagnostics/summary";
import { formatTime } from "@/lib/utils";

// The bundle's 10 s windows as a few small line charts on one shared time
// axis. Lines break where there is no data. Feed down and degraded periods
// are shaded areas with a label, switches are labelled lines. Every series
// has its own dash pattern and a legend label, so none is told apart by
// colour alone.

const DASHES = ["0", "6 3", "2 3", "8 3 2 3"] as const;
/** Past this many switches the labels would pile up; the lines stay. */
const MAX_SWITCH_LABELS = 30;

interface Series {
  key: string;
  label: string;
}

export interface ChartMarks {
  domain: [number, number];
  feed: FeedPeriod[];
  switches: SwitchMark[];
}

const tick = (t: number) => formatTime(new Date(t).toISOString());
const tooltipTime = (t: unknown) => new Date(Number(t)).toLocaleTimeString("en-GB");

function WindowChart({
  title,
  rows,
  series,
  marks,
  step = false,
  unit,
}: {
  title: string;
  rows: LiveWindowRow[];
  series: Series[];
  marks: ChartMarks;
  step?: boolean;
  unit?: string;
}) {
  const shown = series.filter((s) => rows.some((r) => typeof r[s.key] === "number"));
  const labelSwitches = marks.switches.length <= MAX_SWITCH_LABELS;
  return (
    <ChartCard title={title} isEmpty={shown.length === 0} height={200}>
      <LineChart data={withGaps(rows)}>
        <CartesianGrid strokeDasharray="3 3" className="stroke-border" />
        <XAxis dataKey="t" type="number" scale="time" domain={marks.domain} allowDataOverflow tickFormatter={tick} tick={AXIS_TICK} className="fill-muted-foreground" minTickGap={40} />
        <YAxis tick={AXIS_TICK} className="fill-muted-foreground" width={48} unit={unit} />
        <Tooltip contentStyle={CHART_TOOLTIP_STYLE} labelFormatter={tooltipTime} />
        <Legend wrapperStyle={LEGEND_WRAPPER_STYLE} />
        {marks.feed.map((p) => (
          <ReferenceArea
            key={`${p.state}-${p.fromMs}`}
            x1={p.fromMs}
            x2={Math.max(p.toMs, p.fromMs + 1)}
            ifOverflow="hidden"
            fill="var(--destructive)"
            fillOpacity={p.state === "down" ? 0.18 : 0.08}
            stroke="var(--destructive)"
            strokeDasharray={p.state === "down" ? undefined : "4 3"}
            label={{ value: p.state === "down" ? "Feed down" : "Degraded", position: "insideTopLeft", fontSize: 10, fill: "var(--foreground)" }}
          />
        ))}
        {marks.switches.map((m) => (
          <ReferenceLine
            key={`switch-${m.timeMs}`}
            x={m.timeMs}
            ifOverflow="hidden"
            stroke={m.problem ? "var(--destructive)" : "var(--muted-foreground)"}
            strokeDasharray="2 2"
            label={labelSwitches ? { value: m.label, position: "insideBottomRight", fontSize: 10, fill: "var(--muted-foreground)" } : undefined}
          />
        ))}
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

export function IngestCharts({ rows, marks }: { rows: LiveWindowRow[]; marks: ChartMarks }) {
  return (
    <>
      <WindowChart
        title="Bitrate (kbps)"
        rows={rows}
        marks={marks}
        series={[
          { key: "kbps", label: "Received" },
          { key: "target_kbps", label: "Target" },
        ]}
      />
      <WindowChart title="Round trip (ms)" rows={rows} marks={marks} series={[{ key: "rtt_ms", label: "RTT" }]} />
      <WindowChart
        title="Loss and drops (% of packets)"
        rows={rows}
        marks={marks}
        unit="%"
        series={[
          { key: "loss_pct", label: "Lost" },
          { key: "drop_pct", label: "Dropped" },
        ]}
      />
      <WindowChart
        title="Links"
        rows={rows}
        marks={marks}
        step
        series={[
          { key: "links_alive", label: "Alive" },
          { key: "links", label: "Total" },
        ]}
      />
    </>
  );
}

export function ObsOutputCharts({ rows, marks }: { rows: LiveWindowRow[]; marks: ChartMarks }) {
  return (
    <>
      <WindowChart
        title="Cloud OBS frames per 10 s"
        rows={rows}
        marks={marks}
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
        marks={marks}
        series={[{ key: "congestion_max", label: "Congestion" }]}
      />
    </>
  );
}
