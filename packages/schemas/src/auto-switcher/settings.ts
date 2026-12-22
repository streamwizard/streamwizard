import { z } from "zod";
import {
  AUTO_SWITCHER_DEFAULT_PRESET,
  AUTO_SWITCHER_LEGACY_PRESET_MAP,
  AUTO_SWITCHER_PRESET_SETTINGS,
  AUTO_SWITCHER_PLACE_PRESETS,
  AUTO_SWITCHER_PRESETS,
  type AutoSwitcherPlacePreset,
  type AutoSwitcherPreset,
  type AutoSwitcherSensitivityPreset,
} from "./constants";
import type { AutoSwitcherThresholds } from "./auto-switcher";

// Settings of the new switcher (SWIRL-483). Shared contract with that
// service: these snake_case names and ranges are what rest-api sends in GET /internal/auto-switcher/configs. 0 = off for low_bitrate_kbps,
// min_fps, max_drop_pct and rtt_limit_ms. Seconds are whole seconds.

const int = (min: number, max: number) => z.number().int().min(min).max(max);

export const autoSwitcherSettingsSchema = z.object({
  low_bitrate_kbps: int(0, 20000),
  min_fps: int(0, 60),
  // Not an integer: old advanced configs hold values such as 0.5.
  max_drop_pct: z.number().min(0).max(50),
  rtt_limit_ms: z.number().int().refine((v) => v === 0 || (v >= 50 && v <= 10000), "0 (off) or 50–10000"),
  fallback_after_s: int(1, 60),
  offline_grace_s: int(0, 60),
  recover_after_s: int(2, 300),
  startup_after_s: int(1, 120),
  min_scene_time_s: int(0, 120),
  flap_backoff_max: int(1, 8),
});

export type AutoSwitcherSettings = z.infer<typeof autoSwitcherSettingsSchema>;

export const autoSwitcherPresetSchema = z.enum(AUTO_SWITCHER_PRESETS);

/** One live scene; `live_scenes` holds at most 20, the first is the primary. */
export const autoSwitcherSceneRefSchema = z.object({ uuid: z.string().min(1).max(200), name: z.string().max(200).nullable() });
export type AutoSwitcherSceneRef = z.infer<typeof autoSwitcherSceneRefSchema>;
export const autoSwitcherLiveScenesSchema = z.array(autoSwitcherSceneRefSchema).max(20);

/**
 * The numbers the switcher runs with. A place preset gives its own numbers;
 * `custom` gives the stored custom values over `move`, so a setting added
 * later still has a value. Anything unreadable falls back to `move`.
 */
export function resolveSettings(preset: string | null | undefined, custom: unknown): AutoSwitcherSettings {
  const base = AUTO_SWITCHER_PRESET_SETTINGS[AUTO_SWITCHER_DEFAULT_PRESET];
  if (preset === "custom") {
    const merged = autoSwitcherSettingsSchema.safeParse({ ...base, ...(isObject(custom) ? custom : {}) });
    return merged.success ? merged.data : base;
  }
  return preset && Object.hasOwn(AUTO_SWITCHER_PRESET_SETTINGS, preset)
    ? AUTO_SWITCHER_PRESET_SETTINGS[preset as Exclude<AutoSwitcherPreset, "custom">]
    : base;
}

// ─── Places and the frozen time (settings pages, SWIRL-489) ─────────────────
// The pages show one "frozen for" value that sets both fallback_after_s and
// offline_grace_s. Custom values that differ from a place only in those two
// still belong to that place: which place is derived, never stored.

/**
 * What the form shows, unvalidated: a place's numbers, or the custom values
 * over `move`. Unlike resolveSettings, a half-typed custom value stays.
 */
export function currentSettings(preset: string, custom: unknown): AutoSwitcherSettings {
  if (preset !== "custom") return resolveSettings(preset, null);
  return { ...AUTO_SWITCHER_PRESET_SETTINGS[AUTO_SWITCHER_DEFAULT_PRESET], ...(isObject(custom) ? custom : {}) };
}

const FROZEN_KEYS: readonly string[] = ["fallback_after_s", "offline_grace_s"];

/** The place these settings belong to, or null for own values. */
export function placeOf(preset: string, custom: unknown): AutoSwitcherPlacePreset | null {
  if (preset !== "custom") return (AUTO_SWITCHER_PLACE_PRESETS as readonly string[]).includes(preset) ? (preset as AutoSwitcherPlacePreset) : null;
  const s = currentSettings(preset, custom);
  const keys = Object.keys(s) as (keyof AutoSwitcherSettings)[];
  return (
    AUTO_SWITCHER_PLACE_PRESETS.find((p) =>
      keys.every((k) => FROZEN_KEYS.includes(k) || s[k] === AUTO_SWITCHER_PRESET_SETTINGS[p][k]),
    ) ?? null
  );
}

/**
 * Stored custom values over `move`, as resolveSettings runs them, when they
 * are readable and in range; else null.
 */
export function readCustomSettings(custom: unknown): AutoSwitcherSettings | null {
  if (!isObject(custom)) return null;
  const parsed = autoSwitcherSettingsSchema.safeParse({ ...AUTO_SWITCHER_PRESET_SETTINGS[AUTO_SWITCHER_DEFAULT_PRESET], ...custom });
  return parsed.success ? parsed.data : null;
}

/** The user's own values: valid custom values that match no place, else null. */
export function ownSettings(custom: unknown): AutoSwitcherSettings | null {
  const valid = readCustomSettings(custom);
  return valid && placeOf("custom", valid) === null ? valid : null;
}

/**
 * Sets the frozen time: custom values seeded from the current numbers, with
 * fallback_after_s and offline_grace_s both `seconds`. The place's own number
 * returns to the plain place (with its own two values); only real own values
 * stay as custom_settings, never a changed copy of a place.
 */
export function applyFrozenTime(
  preset: AutoSwitcherPreset,
  custom: AutoSwitcherSettings | null,
  seconds: number,
): { preset: AutoSwitcherPreset; custom_settings: AutoSwitcherSettings | null } {
  const place = placeOf(preset, custom);
  if (place && AUTO_SWITCHER_PRESET_SETTINGS[place].fallback_after_s === seconds) {
    return { preset: place, custom_settings: ownSettings(custom) };
  }
  return {
    preset: "custom",
    custom_settings: { ...currentSettings(preset, custom), fallback_after_s: seconds, offline_grace_s: seconds },
  };
}

// ─── Conversion of old configs ──────────────────────────────────────────────
// Mirrored by public.auto_switcher_legacy_config() in
// supabase/migrations/20261222150000_auto_switcher_settings.sql, which the
// backfill uses. legacy-cases.ts holds the cases both are tested with.

/** The old columns the conversion reads. */
export interface AutoSwitcherLegacyFields {
  mode?: string | null;
  sensitivity_preset?: string | null;
  advanced_thresholds?: unknown;
  scene_live_uuid?: string | null;
  scene_live_name?: string | null;
}

export interface AutoSwitcherConvertedFields {
  preset: AutoSwitcherPreset;
  custom_settings: AutoSwitcherSettings | null;
  live_scenes: AutoSwitcherSceneRef[];
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

const clamp = (v: number, min: number, max: number) => Math.min(Math.max(v, min), max);

/**
 * Old advanced thresholds as custom settings: polls become seconds 1:1, any
 * missing or non-numeric field takes the `move` value, every value is clamped
 * into its new range. The old engine fell back when ANY metric was bad for its
 * trigger polls and recovered when ALL were good for theirs, so fallback takes
 * the smallest trigger and recover/startup the largest.
 */
export function convertLegacyThresholds(t: Record<string, unknown>): AutoSwitcherSettings {
  const move = AUTO_SWITCHER_PRESET_SETTINGS.move;
  const num = (key: string): number | null => {
    const v = t[key];
    return typeof v === "number" && Number.isFinite(v) ? v : null;
  };
  const nums = (kind: string) =>
    ["bitrate", "rtt", "loss"].map((m) => num(`${m}_${kind}_polls`)).filter((v): v is number => v !== null);
  const pick = (values: number[], f: (...v: number[]) => number, fallback: number) =>
    values.length ? Math.round(f(...values)) : fallback;

  const bitrate = num("bitrate_min_kbps");
  const loss = num("loss_max_pct");
  const rtt = num("rtt_max_ms");
  const offline = num("offline_timeout_seconds");
  const rttMs = rtt === null ? move.rtt_limit_ms : Math.round(rtt);

  return {
    low_bitrate_kbps: bitrate === null ? move.low_bitrate_kbps : clamp(Math.round(bitrate), 0, 20000),
    min_fps: move.min_fps,
    max_drop_pct: loss === null ? move.max_drop_pct : clamp(loss, 0, 50),
    rtt_limit_ms: rttMs <= 0 ? 0 : clamp(rttMs, 50, 10000),
    fallback_after_s: clamp(pick(nums("trigger"), Math.min, move.fallback_after_s), 1, 60),
    offline_grace_s: offline === null ? move.offline_grace_s : clamp(Math.round(offline) - 4, 0, 60),
    recover_after_s: clamp(pick(nums("recover"), Math.max, move.recover_after_s), 2, 300),
    startup_after_s: clamp(pick(nums("startup"), Math.max, move.startup_after_s), 1, 120),
    min_scene_time_s: move.min_scene_time_s,
    flap_backoff_max: move.flap_backoff_max,
  };
}

/**
 * The new columns for an old config: `fast` → city, `balanced` → move,
 * `relaxed` → remote; advanced mode with thresholds → custom. Thresholds are
 * converted whatever the mode, so custom values survive a return to a preset.
 * The pin (label → key id) needs the user's keys and is resolved apart.
 */
export function convertLegacyConfig(row: AutoSwitcherLegacyFields): AutoSwitcherConvertedFields {
  const thresholds = isObject(row.advanced_thresholds) ? row.advanced_thresholds : null;
  const old = row.sensitivity_preset;
  const legacy = old && Object.hasOwn(AUTO_SWITCHER_LEGACY_PRESET_MAP, old)
    ? AUTO_SWITCHER_LEGACY_PRESET_MAP[old as keyof typeof AUTO_SWITCHER_LEGACY_PRESET_MAP]
    : null;
  return {
    preset: row.mode === "advanced" && thresholds ? "custom" : (legacy ?? AUTO_SWITCHER_DEFAULT_PRESET),
    custom_settings: thresholds ? convertLegacyThresholds(thresholds) : null,
    live_scenes: row.scene_live_uuid ? [{ uuid: row.scene_live_uuid, name: row.scene_live_name ?? null }] : [],
  };
}

// ─── The old columns for new settings ───────────────────────────────────────
// the old TypeScript switcher reads only the old columns, so every save of the new
// settings writes these along. Remove this together with that app.

/** The nearest old preset per place. Only read when the thresholds are unreadable. */
const LEGACY_PRESET_OF: Record<AutoSwitcherPlacePreset, AutoSwitcherSensitivityPreset> = {
  fixed: "fast",
  city: "fast",
  move: "balanced",
  remote: "relaxed",
};

/**
 * "Off" for the old switcher: a limit no sample goes over. It has no off
 * value, and 0 would make every second bad.
 */
const LEGACY_RTT_OFF_MS = 60_000;
const LEGACY_LOSS_OFF_PCT = 100;

/**
 * The settings as the old switcher's thresholds, always in its advanced mode,
 * so it runs the numbers the page shows and not those of an old preset. One of
 * its polls is a second. Its offline timeout counts from the last sample, and
 * OBS plays about 4 s of buffered video after that (the same 4 s
 * convertLegacyThresholds takes off). It has no lowest frame rate, shortest
 * time on a scene or longer wait: those three do nothing there.
 */
export function legacyColumnsFor(
  preset: AutoSwitcherPreset,
  custom: AutoSwitcherSettings | null,
): { mode: "advanced"; sensitivity_preset: AutoSwitcherSensitivityPreset; advanced_thresholds: AutoSwitcherThresholds } {
  const s = resolveSettings(preset, custom);
  const place = placeOf(preset, custom);
  return {
    mode: "advanced",
    sensitivity_preset: place ? LEGACY_PRESET_OF[place] : "balanced",
    advanced_thresholds: {
      bitrate_min_kbps: s.low_bitrate_kbps,
      rtt_max_ms: s.rtt_limit_ms || LEGACY_RTT_OFF_MS,
      loss_max_pct: s.max_drop_pct || LEGACY_LOSS_OFF_PCT,
      bitrate_trigger_polls: s.fallback_after_s,
      rtt_trigger_polls: s.fallback_after_s,
      loss_trigger_polls: s.fallback_after_s,
      bitrate_recover_polls: s.recover_after_s,
      rtt_recover_polls: s.recover_after_s,
      loss_recover_polls: s.recover_after_s,
      bitrate_startup_polls: s.startup_after_s,
      rtt_startup_polls: s.startup_after_s,
      loss_startup_polls: s.startup_after_s,
      offline_timeout_seconds: clamp(s.offline_grace_s + 4, 2, 60),
    },
  };
}
