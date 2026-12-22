import { z } from "zod";
import { autoSwitcherConfigSchema, type AutoSwitcherThresholds } from "./auto-switcher";
import {
  AUTO_SWITCHER_CHAT_TEMPLATE_DEFAULTS,
  AUTO_SWITCHER_DEFAULT_PRESET,
  AUTO_SWITCHER_PRESETS,
  type AutoSwitcherPreset,
  type AutoSwitcherSensitivityPreset,
} from "./constants";
import { autoSwitcherPresetSchema, autoSwitcherSettingsSchema, readCustomSettings } from "./settings";

// The switcher settings form, shared by the streamer dashboard, the phone deck
// and web-admin's per-user editor so the three surfaces can't drift on
// validation, defaults or preset wording.

// Everything the settings form edits — the override fields live on the same
// row but are driven by the override controls, not the form.
export const autoSwitcherFormSchema = autoSwitcherConfigSchema
  .omit({
    user_id: true,
    override_scene_uuid: true,
    override_scene_name: true,
    override_expires_at: true,
  })
  .superRefine((val, ctx) => {
    if (!val.enabled) return;
    if (!val.scene_live_uuid) {
      ctx.addIssue({ code: "custom", path: ["scene_live_uuid"], message: "Pick the scene you stream from." });
    }
    if (!val.scene_offline_uuid) {
      ctx.addIssue({ code: "custom", path: ["scene_offline_uuid"], message: "Pick a scene to show when the signal is gone." });
    }
    if (val.scene_model === "three" && !val.scene_degraded_uuid) {
      ctx.addIssue({ code: "custom", path: ["scene_degraded_uuid"], message: "Pick a scene for when the connection gets rough." });
    }
    if (val.warning_source_enabled && !val.warning_source_uuid && !val.warning_source_name) {
      ctx.addIssue({ code: "custom", path: ["warning_source_uuid"], message: "Pick the source to show as a warning." });
    }
    if (val.mode === "advanced" && !val.advanced_thresholds) {
      ctx.addIssue({ code: "custom", path: ["advanced_thresholds"], message: "Advanced mode needs threshold values." });
    }
  });

export type AutoSwitcherFormValues = z.infer<typeof autoSwitcherFormSchema>;

/**
 * The subset of the config row the form reads. Declared structurally so this
 * package stays free of a dependency on the generated Supabase types.
 */
export interface AutoSwitcherConfigRowLike {
  enabled?: boolean | null;
  mode?: string | null;
  scene_model?: string | null;
  scene_live_uuid?: string | null;
  scene_live_name?: string | null;
  scene_degraded_uuid?: string | null;
  scene_degraded_name?: string | null;
  scene_offline_uuid?: string | null;
  scene_offline_name?: string | null;
  sensitivity_preset?: string | null;
  advanced_thresholds?: unknown;
  pinned_stream_key_label?: string | null;
  log_events_enabled?: boolean | null;
  chat_notices_enabled?: boolean | null;
  chat_template_degraded?: string | null;
  chat_template_offline?: string | null;
  chat_template_recovered?: string | null;
  warning_source_enabled?: boolean | null;
  warning_source_uuid?: string | null;
  warning_source_name?: string | null;
  auto_stop_enabled?: boolean | null;
  auto_stop_minutes?: number | null;
}

/** Maps a nullable config row to form defaults, mirroring the column defaults in SQL. */
export function defaultsFrom(row: AutoSwitcherConfigRowLike | null): AutoSwitcherFormValues {
  return {
    enabled: row?.enabled ?? false,
    mode: (row?.mode as "simple" | "advanced") ?? "simple",
    scene_model: (row?.scene_model as "two" | "three") ?? "three",
    scene_live_uuid: row?.scene_live_uuid ?? null,
    scene_live_name: row?.scene_live_name ?? null,
    scene_degraded_uuid: row?.scene_degraded_uuid ?? null,
    scene_degraded_name: row?.scene_degraded_name ?? null,
    scene_offline_uuid: row?.scene_offline_uuid ?? null,
    scene_offline_name: row?.scene_offline_name ?? null,
    sensitivity_preset: (row?.sensitivity_preset as AutoSwitcherSensitivityPreset) ?? "balanced",
    advanced_thresholds: (row?.advanced_thresholds as AutoSwitcherThresholds | null) ?? null,
    pinned_stream_key_label: row?.pinned_stream_key_label ?? null,
    log_events_enabled: row?.log_events_enabled ?? true,
    chat_notices_enabled: row?.chat_notices_enabled ?? false,
    chat_template_degraded: row?.chat_template_degraded ?? AUTO_SWITCHER_CHAT_TEMPLATE_DEFAULTS.degraded,
    chat_template_offline: row?.chat_template_offline ?? AUTO_SWITCHER_CHAT_TEMPLATE_DEFAULTS.offline,
    chat_template_recovered: row?.chat_template_recovered ?? AUTO_SWITCHER_CHAT_TEMPLATE_DEFAULTS.recovered,
    warning_source_enabled: row?.warning_source_enabled ?? false,
    warning_source_uuid: row?.warning_source_uuid ?? null,
    warning_source_name: row?.warning_source_name ?? null,
    auto_stop_enabled: row?.auto_stop_enabled ?? false,
    auto_stop_minutes: row?.auto_stop_minutes ?? 10,
  };
}

// ─── The new switcher's place (SWIRL-486) ───────────────────────────────────
// The form above still edits the old columns; a save fills preset,
// custom_settings and live_scenes through convertLegacyConfig(). The phone
// app's routes edit the new columns themselves.

/** What a place or frozen-time change writes: only the place and the custom values. */
export const autoSwitcherPresetFormSchema = z
  .object({
    preset: autoSwitcherPresetSchema,
    // Kept when the user goes back to a place, so it is not tied to preset.
    custom_settings: autoSwitcherSettingsSchema.nullable(),
  })
  .superRefine((val, ctx) => {
    if (val.preset === "custom" && !val.custom_settings) {
      ctx.addIssue({ code: "custom", path: ["custom_settings"], message: "Pick a place, or set your own values." });
    }
  });

export type AutoSwitcherPresetFormValues = z.infer<typeof autoSwitcherPresetFormSchema>;

/** The row's place and custom values, with the column defaults for no row. */
export function presetDefaultsFrom(
  row: { preset?: string | null; custom_settings?: unknown } | null,
): AutoSwitcherPresetFormValues {
  const custom = readCustomSettings(row?.custom_settings);
  const stored = (AUTO_SWITCHER_PRESETS as readonly string[]).includes(row?.preset ?? "")
    ? (row!.preset as AutoSwitcherPreset)
    : AUTO_SWITCHER_DEFAULT_PRESET;
  // Custom without readable values runs as `move` (resolveSettings); load it so.
  return { preset: stored === "custom" && !custom ? AUTO_SWITCHER_DEFAULT_PRESET : stored, custom_settings: custom };
}
