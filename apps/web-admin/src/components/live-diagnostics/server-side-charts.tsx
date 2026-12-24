"use client";

import { CartesianGrid, Legend, Line, LineChart, ReferenceArea, ReferenceLine, Tooltip, XAxis, YAxis } from "recharts";
import type { LiveWindowRow } from "@repo/metrics";
import { AXIS_TICK, CHART_TOOLTIP_STYLE, ChartCard, chartColor, LEGEND_WRAPPER_STYLE } from "@/components/shared/charts/chart-kit";
import { WINDOW_MS, withGaps, type ChartMarks } from "@/lib/live-diagnostics/chart-gaps";
import type { SwitchMark } from "@/lib/live-diagnostics/summary";
import { formatLocalTime } from "@/lib/local-time";

// The bundle's 10 s windows as a few small line charts on one shared time
// axis. Lines break where there is no data. Feed down and degraded periods are
// shaded areas (solid or dashed edge, named in the legend); switches are thin
// dotted lines, named in the tooltip. Every series has its own dash pattern and a
// legend label, so none is told apart by colour alone.

const DASHES = ["0", "6 3", "2 3", "8 3 2 3"] as const;
// Switches differ by dash and width, not only colour: fine thin and dotted, a problem thicker and dashed.
const SWITCH_LINE = { dash: "1 3", width: 1 };
const SWITCH_PROBLEM_LINE = { dash: "5 3", width: 2 };
/** Series that never have a value: they only put the switch lines and feed areas in the legend. */
const SWITCH_KEYS = ["__switch", "__switch_problem"];
const FEED_KEYS = { down: "__feed_down", degraded: "__feed_degraded" } as const;
const LEGEND_ONLY = [...SWITCH_KEYS, ...Object.values(FEED_KEYS)];

interface Series {
  key: string;
  label: string;
}

const minutes = (t: number) => formatLocalTime(new Date(t), "clock");
const seconds = (t: number) => formatLocalTime(new Date(t), "clockSeconds");
// A short window repeats HH:mm on every tick: show seconds there.
const tickFor = ([from, to]: [number, number]) => (to - from < 15 * 60_000 ? seconds : minutes);

const whole = (unit: string) => (v: number) => `${Math.round(v)}${unit}`;
const oneDecimal = (unit: string) => (v: number) => `${v.toFixed(1)}${unit}`;

interface TooltipProps {
  active?: boolean;
  label?: unknown;
  payload?: readonly { name?: unknown; value?: unknown; color?: string; dataKey?: unknown }[];
}

/** Time, each series rounded with its unit, and the switches within a window of that time. */
function ChartTooltip({ active, label, payload, format, switches }: TooltipProps & { format: (v: number) => string; switches: SwitchMark[] }) {
  const t = Number(label);
  if (!active || !Number.isFinite(t)) return null;
  const values = (payload ?? []).filter((p) => !LEGEND_ONLY.includes(String(p.dataKey)) && typeof p.value === "number");
  const near = switches.filter((m) => Math.abs(m.timeMs - t) <= WINDOW_MS);
  if (values.length === 0 && near.length === 0) return null;
  return (
    <div style={CHART_TOOLTIP_STYLE} className="space-y-0.5 px-2.5 py-1.5">
      <p className="font-medium tabular-nums">{seconds(t)}</p>
      {values.map((p) => (
        <p key={String(p.dataKey)} className="tabular-nums">
          {String(p.name)}: {format(p.value as number)}
        </p>
      ))}
      {near.map((m, i) => (
        <p key={i} className={m.problem ? "text-destructive" : "text-muted-foreground"}>
          {seconds(m.timeMs)} {m.title}
        </p>
      ))}
    </div>
  );
}

function WindowChart({
  title,
  rows,
  series,
  marks,
  format,
  step = false,
  unit,
}: {
  title: string;
  rows: LiveWindowRow[];
  series: Series[];
  marks: ChartMarks;
  format: (v: number) => string;
  step?: boolean;
  unit?: string;
}) {
  const shown = series.filter((s) => rows.some((r) => typeof r[s.key] === "number"));
  return (
    <ChartCard title={title} isEmpty={shown.length === 0} height={200}>
      <LineChart data={withGaps(rows)}>
        <CartesianGrid strokeDasharray="3 3" className="stroke-border" />
        <XAxis
          dataKey="t"
          type="number"
          scale="time"
          domain={marks.domain}
          allowDataOverflow
          tickFormatter={tickFor(marks.domain)}
          tick={AXIS_TICK}
          className="fill-muted-foreground"
          minTickGap={40}
        />
        <YAxis tick={AXIS_TICK} className="fill-muted-foreground" width={48} unit={unit} />
        <Tooltip content={<ChartTooltip format={format} switches={marks.switches} />} />
        <Legend wrapperStyle={LEGEND_WRAPPER_STYLE} />
        {marks.feed.map((p, i) => (
          <ReferenceArea
            key={`feed-${i}`}
            x1={p.fromMs}
            x2={Math.max(p.toMs, p.fromMs + 1)}
            ifOverflow="hidden"
            fill="var(--destructive)"
            fillOpacity={p.state === "down" ? 0.18 : 0.08}
            stroke="var(--destructive)"
            strokeDasharray={p.state === "down" ? undefined : "4 3"}
          />
        ))}
        {marks.switches.map((m, i) => (
          <ReferenceLine
            key={`switch-${i}`}
            x={m.timeMs}
            ifOverflow="hidden"
            stroke={m.problem ? "var(--destructive)" : "var(--muted-foreground)"}
            strokeWidth={(m.problem ? SWITCH_PROBLEM_LINE : SWITCH_LINE).width}
            strokeDasharray={(m.problem ? SWITCH_PROBLEM_LINE : SWITCH_LINE).dash}
          />
        ))}
        {shown.map((s, i) => (
          <Line
            key={s.key}
            dataKey={s.key}
            name={s.label}
            type={step ? "stepAfter" : "linear"}
            stroke={chartColor(i)}
            strokeDasharray={DASHES[i % DASHES.length]}
            strokeWidth={2}
            dot={false}
            connectNulls={false}
            isAnimationActive={false}
          />
        ))}
        {(["down", "degraded"] as const).map(
          (state) =>
            marks.feed.some((p) => p.state === state) && (
              <Line
                key={FEED_KEYS[state]}
                dataKey={FEED_KEYS[state]}
                name={state === "down" ? "Feed down" : "Degraded"}
                legendType="plainline"
                stroke="var(--destructive)"
                strokeWidth={2}
                strokeDasharray={state === "down" ? undefined : "4 3"}
                dot={false}
                activeDot={false}
                isAnimationActive={false}
              />
            ),
        )}
        {[false, true].map(
          (problem) =>
            marks.switches.some((m) => m.problem === problem) && (
              <Line
                key={SWITCH_KEYS[Number(problem)]}
                dataKey={SWITCH_KEYS[Number(problem)]}
                name={problem ? "Switch problem" : "Switch"}
                legendType="plainline"
                stroke={problem ? "var(--destructive)" : "var(--muted-foreground)"}
                strokeWidth={(problem ? SWITCH_PROBLEM_LINE : SWITCH_LINE).width}
                strokeDasharray={(problem ? SWITCH_PROBLEM_LINE : SWITCH_LINE).dash}
                dot={false}
                activeDot={false}
                isAnimationActive={false}
              />
            ),
        )}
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
        format={whole(" kbps")}
        series={[
          { key: "kbps", label: "Received" },
          { key: "target_kbps", label: "Target" },
        ]}
      />
      <WindowChart title="Round trip (ms)" rows={rows} marks={marks} format={oneDecimal(" ms")} series={[{ key: "rtt_ms", label: "RTT" }]} />
      <WindowChart
        title="Loss and drops (% of packets)"
        rows={rows}
        marks={marks}
        unit="%"
        format={oneDecimal(" %")}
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
        format={whole("")}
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
        format={whole(" frames")}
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
        format={(v) => v.toFixed(2)}
        series={[{ key: "congestion_max", label: "Congestion" }]}
      />
    </>
  );
}
