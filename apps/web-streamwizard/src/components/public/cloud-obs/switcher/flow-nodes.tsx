"use client";

import type { ComponentType, ReactNode } from "react";
import { motion } from "motion/react";
import { Footprints, Radio, Smartphone } from "lucide-react";
import { FaTwitch } from "react-icons/fa";
import { STATUS_ICONS, progressText, statusText } from "@repo/obs-web/auto-switcher-status-text";
import { SCENE_NAMES } from "@/components/public/cloud-obs/switcher/switcher-engine";
import { SignalSlider } from "@/components/public/cloud-obs/switcher/signal-slider";
import type {
  MetricKey,
  MetricReading,
  Notice,
  Sample,
} from "@/components/public/cloud-obs/switcher/switcher-demo-store";
import type { StatusTextInput } from "@repo/obs-web/auto-switcher-status-text";
import type { EdgeTone } from "@/components/public/cloud-obs/switcher/flow-edges";

/*
 * The stations of the switcher flow diagram. Presentational: the store wiring
 * lives in switcher-flow. The phone shows what you send, the switcher says
 * what it is doing in the product's own words, the scenes show where OBS is,
 * Twitch shows what chat gets.
 */

function formatValue(key: MetricKey, value: number | null, unit: string): string {
  if (value === null || (key === "bitrate" && value <= 0)) return "no picture";
  if (key === "drop") return `${value.toFixed(1)} ${unit}`;
  return `${value.toLocaleString("en-US")} ${unit}`;
}

/** The limit in words, so a bad signal never shows by colour alone. */
function limitText(reading: MetricReading): string {
  if (reading.key === "bitrate") return "not judged with a frame rate";
  if (reading.limit === null) return "off";
  return `${reading.bad ? "bad, " : ""}${reading.rule} ${reading.limit} ${reading.unit}`;
}

function NodeShell({
  icon: Icon,
  title,
  className = "",
  children,
}: {
  icon?: ComponentType<{ className?: string }>;
  title: string;
  className?: string;
  children?: ReactNode;
}) {
  return (
    <div className={`rounded-xl border border-white/[0.08] bg-white/[0.03] ${className}`}>
      <div className="flex items-center gap-1.5">
        {Icon ? <Icon className="h-3.5 w-3.5 shrink-0 text-purple-300" aria-hidden="true" /> : null}
        <p className="font-mono text-[10px] tracking-widest text-muted-foreground uppercase">{title}</p>
      </div>
      {children}
    </div>
  );
}

const SIGNAL_VALUE: Record<MetricKey, (signal: Sample) => number> = {
  fps: (signal) => signal.fps,
  bitrate: (signal) => signal.kbps,
  drop: (signal) => signal.drop,
};

export function PhoneNode({
  mode,
  signal,
  metrics,
  onGrab,
  onChange,
  onWalk,
}: {
  mode: "walk" | "manual";
  signal: Sample;
  metrics: MetricReading[];
  onGrab: () => void;
  onChange: (key: MetricKey, value: number) => void;
  onWalk: () => void;
}) {
  return (
    <NodeShell icon={Smartphone} title="Your phone or encoder" className="p-4">
      {/* Fixed-height slot so switching modes never moves the sliders. */}
      <div className="mt-1.5 flex h-7 items-center">
        {mode === "walk" ? (
          <p className="text-[11px] text-muted-foreground">What you send</p>
        ) : (
          <button
            type="button"
            onClick={onWalk}
            className="flex items-center gap-1.5 rounded-md border border-purple-400/40 bg-purple-400/10 px-2.5 py-1 text-[11px] font-medium text-purple-100 transition-colors hover:border-purple-400/60 hover:bg-purple-400/15"
          >
            <Footprints className="h-3 w-3" aria-hidden="true" />
            Take a walk
          </button>
        )}
      </div>
      <div className="mt-3 space-y-3">
        {metrics.map((reading) => {
          const value = SIGNAL_VALUE[reading.key](signal);
          return (
            <div key={reading.key}>
              <div className="flex items-baseline justify-between gap-3">
                <p className="text-xs font-medium text-foreground">{reading.label}</p>
                <p className="font-mono text-xs tabular-nums text-foreground">
                  {formatValue(reading.key, signal.kbps <= 0 ? null : value, reading.unit)}
                </p>
              </div>
              <div className="mt-1.5">
                <SignalSlider
                  metricKey={reading.key}
                  value={value}
                  threshold={reading.limit}
                  mode={mode}
                  onGrab={onGrab}
                  onChange={(next) => onChange(reading.key, next)}
                />
              </div>
            </div>
          );
        })}
      </div>
    </NodeShell>
  );
}

export function IngestNode({ absent, offlineAfter }: { absent: number; offlineAfter: number }) {
  return (
    <NodeShell icon={Radio} title="Ingest" className="p-3">
      {absent > 0 ? (
        <p className="mt-1 font-mono text-[10px] tabular-nums text-red-300">
          No picture {Math.min(absent, offlineAfter)} s of {offlineAfter} s
        </p>
      ) : (
        <p className="mt-1 text-[11px] text-muted-foreground">Stats once a second</p>
      )}
    </NodeShell>
  );
}

export function SwitcherNode({
  status,
  warning,
  metrics,
}: {
  status: StatusTextInput;
  warning: boolean;
  metrics: MetricReading[];
}) {
  const line = statusText(status, 0);
  const Icon = STATUS_ICONS[line.kind];
  const progress = progressText(status);

  return (
    <NodeShell title="Auto switcher" className="p-4">
      <p className="mt-2 flex items-center gap-1.5 text-sm font-medium text-foreground" aria-live="polite">
        <Icon className="h-4 w-4 shrink-0" aria-hidden />
        {line.title}
      </p>
      {warning ? <p className="mt-1 text-[10px] text-amber-200">Warning source on</p> : null}
      {/* Fixed-height slot so the countdown coming and going never reflows the node. */}
      <div className="mt-2 h-8">
        {progress ? (
          <>
            <p className="font-mono text-[10px] tabular-nums text-muted-foreground">{progress.text}</p>
            <div className="mt-1 h-1 overflow-hidden rounded-full bg-white/[0.07]">
              <div
                className="h-full rounded-full bg-purple-300 transition-[width] duration-500 ease-out motion-reduce:transition-none"
                style={{ width: `${progress.percent}%` }}
              />
            </div>
          </>
        ) : null}
      </div>
      <ul className="mt-1 space-y-1">
        {metrics.map((reading) => (
          <li key={reading.key} className="flex items-baseline justify-between gap-2 text-[10px]">
            <span className="text-muted-foreground">{reading.label}</span>
            <span className={`font-mono tabular-nums ${reading.bad ? "text-red-300" : "text-muted-foreground"}`}>
              {limitText(reading)}
            </span>
          </li>
        ))}
      </ul>
    </NodeShell>
  );
}

const ACTIVE_CARD: Record<EdgeTone, string> = {
  emerald: "border-emerald-400/40 bg-emerald-400/[0.06]",
  amber: "border-amber-400/40 bg-amber-400/[0.06]",
  red: "border-red-500/40 bg-red-500/[0.06]",
  purple: "border-purple-400/40 bg-purple-400/[0.06]",
};

export type SceneRole = "live" | "offline";

const SCENE_HINT: Record<SceneRole, string> = {
  live: "clean feed",
  offline: "hold screen",
};

function SceneSwatch({ role }: { role: SceneRole }) {
  if (role === "live") {
    return <span aria-hidden="true" className="h-6 w-6 shrink-0 rounded bg-[linear-gradient(160deg,#1b2440_0%,#2a1c3d_55%,#12161f_100%)]" />;
  }
  return (
    <span aria-hidden="true" className="flex h-6 w-6 shrink-0 items-center justify-center rounded bg-[#0a0a10]">
      <span className="h-1 w-1 rounded-full bg-white/25" />
    </span>
  );
}

export function SceneNode({ role, active, tone }: { role: SceneRole; active: boolean; tone: EdgeTone }) {
  return (
    <div
      className={`flex items-center gap-2.5 overflow-hidden rounded-xl border p-3 transition-[opacity,border-color,background-color] duration-500 lg:h-[4.5rem] ${
        active ? ACTIVE_CARD[tone] : "border-white/[0.08] bg-white/[0.03] opacity-50"
      }`}
    >
      <SceneSwatch role={role} />
      <div className="min-w-0">
        <p className="truncate font-mono text-[11px] text-foreground">{SCENE_NAMES[role]}</p>
        <p className="truncate text-[10px] text-muted-foreground">{SCENE_HINT[role]}</p>
      </div>
    </div>
  );
}

const NOTICE_PILL: Record<Notice["kind"], string> = {
  degraded: "border-amber-400/30 bg-amber-400/10 text-amber-100",
  offline: "border-red-500/30 bg-red-500/10 text-red-100",
  recovered: "border-emerald-400/30 bg-emerald-400/10 text-emerald-100",
};

export function TwitchNode({ notice }: { notice: Notice | null }) {
  return (
    <NodeShell icon={FaTwitch} title="Twitch" className="p-3">
      <p className="mt-1 text-[11px] text-muted-foreground">What chat sees</p>
      {/* Fixed-height slot so a notice popping in never reflows the diagram. */}
      <div className="mt-2 flex h-9 items-start">
        {notice ? (
          <motion.p
            key={notice.id}
            initial={{ opacity: 0, scale: 0.95 }}
            animate={{ opacity: 1, scale: 1 }}
            transition={{ duration: 0.25 }}
            className={`max-w-full truncate rounded-full border px-2.5 py-1 text-[10px] ${NOTICE_PILL[notice.kind]}`}
          >
            {notice.text}
          </motion.p>
        ) : null}
      </div>
    </NodeShell>
  );
}
