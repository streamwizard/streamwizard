import type { ComponentType } from "react";
import {
  CircleCheck,
  CirclePause,
  Clock,
  EyeOff,
  Hand,
  Hourglass,
  MonitorOff,
  Settings,
  Shield,
  TriangleAlert,
  WifiOff,
} from "lucide-react";
import type { AutoSwitcherStatus } from "@repo/schemas/auto-switcher/auto-switcher";
import type { AutoSwitcherSceneRef } from "@repo/schemas/auto-switcher/settings";

// The one source of the switcher's status words and icons, used by the
// dashboard's status block and the deck's status strip. The new fields (mode,
// pause_reason, actual_scene, progress) are optional: an older status without
// them still gets a line from `state`.

export type StatusKind =
  | "obs_unavailable"
  | "unconfigured"
  | "privacy"
  | "hold"
  | "paused"
  | "blind"
  | "idle"
  | "startup"
  | "live"
  | "degraded"
  | "offline";

export interface StatusText {
  kind: StatusKind;
  title: string;
  detail: string | null;
}

// Every state has its own icon and words, never colour alone.
export const STATUS_ICONS: Record<StatusKind, ComponentType<{ className?: string }>> = {
  obs_unavailable: MonitorOff,
  unconfigured: Settings,
  privacy: Shield,
  hold: Hand,
  paused: CirclePause,
  blind: EyeOff,
  idle: Clock,
  startup: Hourglass,
  live: CircleCheck,
  degraded: TriangleAlert,
  offline: WifiOff,
};

export function formatRemaining(ms: number): string {
  const total = Math.max(0, Math.round(ms / 1000));
  const m = Math.floor(total / 60);
  const s = total % 60;
  return m > 0 ? `${m}m ${s}s` : `${s}s`;
}

export function statusText(s: AutoSwitcherStatus, now: number): StatusText {
  if (s.mode === "obs_unavailable") {
    return { kind: "obs_unavailable", title: "OBS is not running", detail: "The switcher waits until OBS is back." };
  }
  if (s.mode === "unconfigured") {
    return {
      kind: "unconfigured",
      title: "Scenes missing",
      detail: "Pick a live scene and a connection-lost scene below.",
    };
  }
  if (s.state === "privacy" || s.mode === "privacy") {
    return { kind: "privacy", title: "Privacy scene on", detail: "The switcher keeps the privacy scene on." };
  }
  if (s.state === "override" || s.mode === "hold") {
    const expires = s.override?.expires_at ? Date.parse(s.override.expires_at) : null;
    return {
      kind: "hold",
      title: `Holding ${s.override?.scene_name ?? "a scene"}`,
      detail:
        expires === null
          ? "The switcher waits until you release it."
          : `The switcher takes over again in ${formatRemaining(expires - now)}.`,
    };
  }
  if (s.state === "paused" || s.mode === "paused") {
    if (s.pause_reason === "unmanaged_scene") {
      return {
        kind: "paused",
        title: s.actual_scene?.name
          ? `Paused, you picked the scene ${s.actual_scene.name}`
          : "Paused, you picked another scene",
        detail: "It starts again when you go to one of its own scenes.",
      };
    }
    if (s.pause_reason === "manual_change") {
      return {
        kind: "paused",
        title: "You changed the scene yourself",
        detail: "It stays until your connection changes.",
      };
    }
    return { kind: "paused", title: "Paused", detail: null };
  }
  switch (s.state) {
    case "blind":
      return {
        kind: "blind",
        title: "No stats coming in",
        detail: "The switcher does not switch until the stats are back.",
      };
    case "startup":
      return { kind: "startup", title: "Starting up", detail: "Checking your connection before going live." };
    case "live":
      return { kind: "live", title: "Live", detail: "Your connection is good." };
    case "degraded":
      return {
        kind: "degraded",
        title: "Bad connection",
        detail: "OBS shows another scene until your connection is good again.",
      };
    case "offline":
      return {
        kind: "offline",
        title: "Connection lost",
        detail: "OBS shows the connection-lost scene until your stream is back.",
      };
    default:
      return { kind: "idle", title: "Waiting for your stream", detail: "Start streaming and this fills in." };
  }
}

/** The progress toward the next switch, or null when nothing is building up. */
export function progressText(p: AutoSwitcherStatus["progress"]): { text: string; percent: number } | null {
  if (!p?.toward || p.needed_ms <= 0) return null;
  const done = Math.min(p.elapsed_ms, p.needed_ms);
  const of = `${Math.floor(done / 1000)} of ${Math.ceil(p.needed_ms / 1000)} s`;
  const text = {
    fallback: `Bad connection for ${of}. Then OBS switches away.`,
    offline: `Picture gone for ${of}. Then the connection-lost scene.`,
    recover: `Good again for ${of}. Then back to live.`,
  }[p.toward];
  return { text, percent: Math.round((done / p.needed_ms) * 100) };
}

const REASONS: Record<string, string> = {
  auto_fallback: "bad connection",
  auto_recover: "connection good again",
  auto_offline: "connection lost",
  auto_stop: "stream stopped",
  override: "hold",
  manual: "changed by you",
};

export function reasonLabel(reason: string): string {
  return REASONS[reason] ?? reason;
}

// ─── Scene strip ────────────────────────────────────────────────────────────

export interface StripScene {
  key: "picked" | "live" | "low" | "offline";
  name: string;
  /** The situation the scene is for, or "You picked" for an unmanaged one. */
  situation: string;
  onAir: boolean;
}

/**
 * The scenes for each situation, side by side, with the one on air marked.
 * `onAir` is the scene OBS shows (uuid when known, else matched by name), or
 * null when unknown: then nothing is marked. An unmanaged scene on air comes
 * first as "You picked". The live tile shows the live scene on air, else the
 * first one.
 */
export function sceneStrip(
  scenes: { live: AutoSwitcherSceneRef[]; low: AutoSwitcherSceneRef | null; offline: AutoSwitcherSceneRef | null },
  onAir: { uuid: string | null; name: string } | null,
): StripScene[] {
  const isOn = (r: AutoSwitcherSceneRef) => !!onAir && (onAir.uuid ? onAir.uuid === r.uuid : onAir.name === r.name);
  const name = (r: AutoSwitcherSceneRef) => r.name ?? "Unnamed scene";
  const managed = [...scenes.live, scenes.low, scenes.offline].filter((r): r is AutoSwitcherSceneRef => r !== null);
  const strip: StripScene[] = [];
  if (onAir && !managed.some(isOn))
    strip.push({ key: "picked", name: onAir.name, situation: "You picked", onAir: true });
  const live = scenes.live.find(isOn) ?? scenes.live[0];
  if (live) strip.push({ key: "live", name: name(live), situation: "Good connection", onAir: isOn(live) });
  if (scenes.low)
    strip.push({ key: "low", name: name(scenes.low), situation: "Bad connection", onAir: isOn(scenes.low) });
  if (scenes.offline) {
    strip.push({ key: "offline", name: name(scenes.offline), situation: "No connection", onAir: isOn(scenes.offline) });
  }
  return strip;
}

// ─── More options summary ───────────────────────────────────────────────────

function joinWords(words: string[]): string {
  return words.length < 2 ? (words[0] ?? "") : `${words.slice(0, -1).join(", ")} and ${words.at(-1)}`;
}

const capitalize = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

/** One plain line on what is on: "Event log on. Chat messages, warning and auto stop off." */
export function optionsSummary(v: {
  log_events_enabled: boolean;
  chat_notices_enabled: boolean;
  warning_source_enabled: boolean;
  auto_stop_enabled: boolean;
  pinned_stream_key_label: string | null;
}): string {
  const options: [string, boolean][] = [
    ["event log", v.log_events_enabled],
    ["chat messages", v.chat_notices_enabled],
    ["warning", v.warning_source_enabled],
    ["auto stop", v.auto_stop_enabled],
  ];
  const on = options.filter(([, enabled]) => enabled).map(([word]) => word);
  const off = options.filter(([, enabled]) => !enabled).map(([word]) => word);
  const parts = [
    on.length ? `${capitalize(joinWords(on))} on.` : "",
    off.length ? `${capitalize(joinWords(off))} off.` : "",
  ];
  if (v.pinned_stream_key_label) parts.push(`Watches only ${v.pinned_stream_key_label}.`);
  return parts.filter(Boolean).join(" ");
}

// ─── Frozen time line ───────────────────────────────────────────────────────

/** The line under the frozen time runs from 0 to this many seconds. */
export const FROZEN_LINE_S = 12;
/** A short dip freezes the picture for about 2 s; the striped part covers it. */
export const SHORT_DIP_S = 2.5;

/** Where the marker for `seconds` sits on the line, in percent; beyond the end it stays at the end. */
export function frozenMarkerPercent(seconds: number): number {
  return Math.min(100, Math.max(0, (seconds / FROZEN_LINE_S) * 100));
}
