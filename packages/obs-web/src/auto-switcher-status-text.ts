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
  Unplug,
  WifiOff,
} from "lucide-react";
import type { AutoSwitcherStatus } from "@repo/schemas/auto-switcher/auto-switcher";

// The one source of the switcher's status words and icons, used by the
// dashboard's status block, the deck's status strip and its hold card. The new fields (mode,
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
  | "offline"
  | "no_status";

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
  no_status: Unplug,
};

export function formatRemaining(ms: number): string {
  const total = Math.max(0, Math.round(ms / 1000));
  const m = Math.floor(total / 60);
  const s = total % 60;
  return m > 0 ? `${m}m ${s}s` : `${s}s`;
}

function unmanagedPause(sceneName: string | null | undefined): StatusText {
  return {
    kind: "paused",
    title: sceneName ? `Paused, you picked the scene ${sceneName}` : "Paused, you picked another scene",
    detail: "It starts again when you go to one of its own scenes.",
  };
}

function holdLine(scene: string | null, expiresAt: string | null, now: number): StatusText {
  return {
    kind: "hold",
    title: `Holding ${scene ?? "a scene"}`,
    detail: expiresAt
      ? `The switcher takes over again in ${formatRemaining(Date.parse(expiresAt) - now)}.`
      : "The switcher waits until you release it.",
  };
}

/** What statusText reads; the website's demo has no full frame. */
export type StatusTextInput = Pick<AutoSwitcherStatus, "state"> &
  Partial<Pick<AutoSwitcherStatus, "mode" | "override" | "pause_reason" | "actual_scene" | "progress">>;

/**
 * The line for a status frame. `sceneName` is OBS's current name for the
 * scene on air, when known (a rename in OBS shows at once).
 */
export function statusText(s: StatusTextInput, now: number, sceneName?: string | null): StatusText {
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
    return holdLine(s.override?.scene_name ?? null, s.override?.expires_at ?? null, now);
  }
  if (s.state === "paused" || s.mode === "paused") {
    if (s.pause_reason === "unmanaged_scene") return unmanagedPause(sceneName ?? s.actual_scene?.name);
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
      // Heading for a switch: not "good" any more, though the live scene is still on.
      if (s.progress?.toward === "offline")
        return { kind: "offline", title: "No picture coming in", detail: "OBS switches scene if this goes on." };
      if (s.progress?.toward === "fallback")
        return { kind: "degraded", title: "Bad connection", detail: "OBS switches scene if this goes on." };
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

/**
 * The line without a status frame (the switcher sends them only while a
 * stream runs). What OBS itself shows still tells something: a scene outside
 * the switcher's own pauses it, like a frame would say. The saved row knows a hold.
 */
export function statusWithoutFrame(
  socketConnected: boolean,
  pickedScene: string | null,
  hold: { scene: string | null; expiresAt: string | null } | null,
  now: number,
): StatusText {
  if (!socketConnected)
    return { kind: "no_status", title: "No live status right now", detail: "Trying to connect again." };
  if (hold) return holdLine(hold.scene, hold.expiresAt, now);
  if (pickedScene) return unmanagedPause(pickedScene);
  return { kind: "idle", title: "Waiting for your stream", detail: "Start streaming and this fills in." };
}

/**
 * The countdown to the next switch, or null when nothing is building up.
 * `sinceFrameMs`: age of the frame. No samples means no new frames, but the
 * time toward the connection-lost scene runs on.
 */
export function progressText(
  s: Pick<AutoSwitcherStatus, "state" | "progress"> | null,
  sinceFrameMs = 0,
): { text: string; percent: number } | null {
  const p = s?.progress;
  if (!p?.toward || p.needed_ms <= 0) return null;
  // Starting up, OBS is on the fallback scene already: only the way back counts.
  if (s?.state === "startup" && p.toward !== "recover") return null;
  // The way back has not begun while the connection is still bad: no countdown that stands still.
  if (p.toward === "recover" && p.elapsed_ms <= 0 && s?.state !== "startup") return null;
  const elapsed = p.elapsed_ms + (p.toward === "offline" ? Math.max(0, sinceFrameMs) : 0);
  const done = Math.min(elapsed, p.needed_ms);
  const left = Math.max(1, Math.ceil((p.needed_ms - done) / 1000));
  return {
    text: p.toward === "recover" ? `Back to live in ${left} s.` : `OBS switches scene in ${left} s.`,
    percent: Math.round((done / p.needed_ms) * 100),
  };
}

/**
 * The switcher's last error in plain words. Known texts come from the engine
 * (switcher-core status.rs and results.rs); anything else gets a general line,
 * with the raw text kept for the title attribute.
 */
export function errorText(raw: string, sceneName: (uuid: string) => string | null): { text: string; raw?: string } {
  const missing = /^scene missing: (.+)$/.exec(raw);
  if (missing) {
    const name = sceneName(missing[1]!);
    return { text: `${name ? `The scene ${name}` : "A scene"} is gone from OBS. Pick another scene and save.` };
  }
  if (raw === "warning source missing") {
    return { text: "The warning source is gone from your live scene. Pick another one and save." };
  }
  if (raw === "obs not running") return { text: "OBS is not running." };
  if (raw === "obs command failed, retrying") return { text: "OBS did not answer. Retrying." };
  return { text: "Something is wrong on our side. Retrying.", raw };
}

const REASONS: Record<string, string> = {
  auto_fallback: "bad connection",
  auto_recover: "connection good again",
  auto_offline: "connection lost",
  auto_stop: "stream stopped",
  override: "held by you",
  manual: "changed by you",
};

export function reasonLabel(reason: string): string {
  return REASONS[reason] ?? reason;
}
