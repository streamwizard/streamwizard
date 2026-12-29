import type { AutoSwitcherStatus } from "@repo/schemas/auto-switcher/auto-switcher";
import type { AutoSwitcherSceneRef } from "@repo/schemas/auto-switcher/settings";
import { statusText, statusWithoutFrame, type StatusText, type StatusTextInput } from "./auto-switcher-status-text";

// What the switcher page shows, worked out from the saved config, the status
// frame (when there is one) and what OBS itself reports. Pure, so the
// dashboard, web-admin and the deck show the same thing.

// ─── Scene strip ────────────────────────────────────────────────────────────

export interface StripScene {
  key: "picked" | "live" | "low" | "offline";
  name: string;
  /** The situation the scene is for, or "You picked" for an unmanaged one. */
  situation: string;
  onAir: boolean;
}

export interface OnAir {
  uuid: string | null;
  name: string;
  /** From a status frame: which role the scene on air has. */
  kind?: "live" | "low" | "offline" | "other";
}

/**
 * The scenes for each situation, side by side, with at most one marked on air.
 * With a frame the scene's `kind` decides; without one the first match in the
 * order good, bad, no connection (by uuid, else by name). A scene that matches
 * none comes first as "You picked". `onAir` null: nothing is marked.
 */
export function sceneStrip(
  scenes: { live: AutoSwitcherSceneRef[]; low: AutoSwitcherSceneRef | null; offline: AutoSwitcherSceneRef | null },
  onAir: OnAir | null,
): StripScene[] {
  const matches = (r: AutoSwitcherSceneRef | null) =>
    !!onAir && !!r && (onAir.uuid ? onAir.uuid === r.uuid : onAir.name === r.name);
  const at = !onAir
    ? null
    : (onAir.kind ??
      (scenes.live.some(matches)
        ? "live"
        : matches(scenes.low)
          ? "low"
          : matches(scenes.offline)
            ? "offline"
            : "other"));
  const name = (r: AutoSwitcherSceneRef) => r.name ?? "Unnamed scene";
  const strip: StripScene[] = [];
  if (at === "other") strip.push({ key: "picked", name: onAir!.name, situation: "You picked", onAir: true });
  const liveOn = at === "live" ? (scenes.live.find(matches) ?? { uuid: onAir!.uuid ?? "", name: onAir!.name }) : null;
  const live = liveOn ?? scenes.live[0];
  if (live) strip.push({ key: "live", name: name(live), situation: "Good connection", onAir: !!liveOn });
  if (scenes.low) strip.push({ key: "low", name: name(scenes.low), situation: "Bad connection", onAir: at === "low" });
  if (scenes.offline) {
    strip.push({ key: "offline", name: name(scenes.offline), situation: "No connection", onAir: at === "offline" });
  }
  return strip;
}

// ─── The status line, strip and "Go back" together ──────────────────────────

type MaybeRef = { uuid?: string | null; name?: string | null } | undefined;

/** The saved scenes, as the saved row or the form's saved values hold them. */
export interface SavedScenes {
  live_scenes?: MaybeRef[] | null;
  scene_degraded_uuid?: string | null;
  scene_degraded_name?: string | null;
  scene_offline_uuid?: string | null;
  scene_offline_name?: string | null;
  override_scene_uuid?: string | null;
  override_scene_name?: string | null;
  override_expires_at?: string | null;
}

function rowHolds(row: Pick<SavedScenes, "override_scene_uuid" | "override_expires_at">, now: number): boolean {
  return !!row.override_scene_uuid && (!row.override_expires_at || Date.parse(row.override_expires_at) > now);
}

function savedHold(
  saved: SavedScenes,
  now: number,
  nameOf: (uuid: string, stored: string | null | undefined) => string | null,
) {
  return saved.override_scene_uuid && rowHolds(saved, now)
    ? {
        scene: nameOf(saved.override_scene_uuid, saved.override_scene_name),
        expiresAt: saved.override_expires_at ?? null,
      }
    : null;
}

export function switcherView(input: {
  status: StatusTextInput | null;
  socketConnected: boolean;
  now: number;
  saved: SavedScenes;
  /** OBS's scene list: its names win over stored ones, so a rename shows at once. */
  scenes: readonly { sceneUuid: string; sceneName: string }[];
  /** OBS's program scene name, used when no frame names the scene on air. */
  currentScene: string | null;
}): { line: StatusText; strip: StripScene[]; goBack: boolean } {
  const { status, saved, scenes } = input;
  const nameOf = (uuid: string, stored: string | null | undefined) =>
    scenes.find((s) => s.sceneUuid === uuid)?.sceneName ?? stored ?? null;
  const ref = (r: MaybeRef): AutoSwitcherSceneRef | null =>
    r?.uuid ? { uuid: r.uuid, name: nameOf(r.uuid, r.name) } : null;
  const actual = status?.actual_scene;
  const onAir: OnAir | null = actual
    ? { uuid: actual.uuid, name: nameOf(actual.uuid, actual.name) ?? "Unnamed scene", kind: actual.kind }
    : input.currentScene
      ? { uuid: null, name: input.currentScene }
      : null;
  const strip = sceneStrip(
    {
      live: (saved.live_scenes ?? []).map(ref).filter((r): r is AutoSwitcherSceneRef => r !== null),
      low: ref({ uuid: saved.scene_degraded_uuid, name: saved.scene_degraded_name }),
      offline: ref({ uuid: saved.scene_offline_uuid, name: saved.scene_offline_name }),
    },
    onAir,
  );
  const line = status
    ? statusText(status, input.now, onAir?.name)
    : statusWithoutFrame(input.socketConnected, savedHold(saved, input.now, nameOf), input.now);
  // Only after an unmanaged scene: after a manual change between its own scenes
  // the switcher would see going back as manual too.
  const goBack = line.kind === "paused" && status?.pause_reason === "unmanaged_scene";
  return { line, strip, goBack };
}

// ─── Hold ───────────────────────────────────────────────────────────────────

/** After a hold or release the saved row is newer than the frames for this long. */
const ROW_WINS_MS = 10_000;

/**
 * Whether a hold is on. A frame says so; without one (or just after a hold
 * or release here) the saved row does, unless its hold has expired. Null when
 * nothing is known: then the page offers both Hold and Release.
 */
export function heldNow(input: {
  status: AutoSwitcherStatus | null;
  row: { override_scene_uuid?: string | null; override_expires_at?: string | null } | null;
  now: number;
  /** When this page last held or released (epoch ms, 0 = never). */
  actedAt: number;
}): boolean | null {
  const { row, now } = input;
  const fromRow = row ? rowHolds(row, now) : null;
  if (input.status && (fromRow === null || now - input.actedAt >= ROW_WINS_MS)) return input.status.override != null;
  return fromRow;
}

// ─── More options summary ───────────────────────────────────────────────────

function joinWords(words: string[]): string {
  return words.length < 2 ? (words[0] ?? "") : `${words.slice(0, -1).join(", ")} and ${words.at(-1)}`;
}

/** A stream key the switcher can watch: the user knows it as a camera. */
export type Camera = { id: string; label: string; stream_key_prefix: string | null };

/**
 * The cameras to pick from, by name. Two with one name get the start of their
 * key behind it. The saved one is always there, also when it isn't among `cameras`.
 */
export function cameraOptions(cameras: readonly Camera[], saved: { id: string | null; label: string | null }): { id: string; label: string }[] {
  const named = cameras.map(({ id, label, stream_key_prefix: prefix }) => {
    const isShared = cameras.some((other) => other.id !== id && other.label === label);
    return { id, label: isShared && prefix ? `${label} (${prefix}…)` : label };
  });
  if (saved.id === null || named.some(({ id }) => id === saved.id)) return named;
  return [...named, { id: saved.id, label: saved.label ?? "Your saved camera" }];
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
