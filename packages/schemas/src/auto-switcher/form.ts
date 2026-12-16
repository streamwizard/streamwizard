import { z } from "zod";
import { autoSwitcherConfigSchema } from "./auto-switcher";
import { AUTO_SWITCHER_CHAT_TEMPLATE_DEFAULTS, AUTO_SWITCHER_DEFAULT_PRESET, AUTO_SWITCHER_PRESETS, type AutoSwitcherPreset } from "./constants";
import {
  autoSwitcherLiveScenesSchema,
  autoSwitcherPresetSchema,
  autoSwitcherSettingsSchema,
  resolveSettings,
} from "./settings";

// The switcher settings form, shared by the streamer dashboard, the phone deck
// and web-admin's per-user editor so the three surfaces can't drift on
// validation, defaults or wording. preset, custom_settings and live_scenes are
// the source of truth (§17.6); the old mode, sensitivity_preset and
// advanced_thresholds columns are no longer written.

// Everything the settings form edits. The hold fields live on the same row
// but are driven by the hold controls, not the form.
export const autoSwitcherFormSchema = autoSwitcherConfigSchema
  .pick({
    enabled: true,
    scene_degraded_uuid: true,
    scene_degraded_name: true,
    scene_offline_uuid: true,
    scene_offline_name: true,
    pinned_stream_key_label: true,
    log_events_enabled: true,
    chat_notices_enabled: true,
    chat_template_degraded: true,
    chat_template_offline: true,
    chat_template_recovered: true,
    warning_source_enabled: true,
    warning_source_uuid: true,
    warning_source_name: true,
    auto_stop_enabled: true,
    auto_stop_minutes: true,
  })
  .extend({
    preset: autoSwitcherPresetSchema,
    // Kept when the user goes back to a place (§17.6), so it is not tied to preset.
    custom_settings: autoSwitcherSettingsSchema.nullable(),
    live_scenes: autoSwitcherLiveScenesSchema,
  })
  .superRefine((val, ctx) => {
    if (val.preset === "custom" && !val.custom_settings) {
      ctx.addIssue({ code: "custom", path: ["custom_settings"], message: "Pick a place, or set your own values." });
    }
    if (!val.enabled) return;
    const live = val.live_scenes.map((s) => s.uuid);
    const low = val.scene_degraded_uuid;
    const offline = val.scene_offline_uuid;
    if (live.length === 0) {
      ctx.addIssue({ code: "custom", path: ["live_scenes"], message: "Pick the scene you stream from." });
    } else if (new Set(live).size !== live.length) {
      ctx.addIssue({ code: "custom", path: ["live_scenes"], message: "A scene is in the list twice. Remove one." });
    }
    if (low && live.includes(low)) {
      ctx.addIssue({ code: "custom", path: ["scene_degraded_uuid"], message: "This is also a live scene. Pick another scene." });
    }
    if (!offline) {
      ctx.addIssue({ code: "custom", path: ["scene_offline_uuid"], message: "Pick a scene for when the connection is lost." });
    } else if (live.includes(offline)) {
      ctx.addIssue({ code: "custom", path: ["scene_offline_uuid"], message: "This is also a live scene. Pick another scene." });
    } else if (offline === low) {
      ctx.addIssue({ code: "custom", path: ["scene_offline_uuid"], message: "This is also the bad-connection scene. Pick another scene." });
    }
    if (val.warning_source_enabled && !val.warning_source_uuid && !val.warning_source_name) {
      ctx.addIssue({ code: "custom", path: ["warning_source_uuid"], message: "Pick the source to show as a warning." });
    }
  });

export type AutoSwitcherFormValues = z.infer<typeof autoSwitcherFormSchema>;

/**
 * The subset of the config row the form reads. Declared structurally so this
 * package stays free of a dependency on the generated Supabase types.
 */
export interface AutoSwitcherConfigRowLike {
  enabled?: boolean | null;
  preset?: string | null;
  custom_settings?: unknown;
  live_scenes?: unknown;
  scene_model?: string | null;
  scene_degraded_uuid?: string | null;
  scene_degraded_name?: string | null;
  scene_offline_uuid?: string | null;
  scene_offline_name?: string | null;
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
  const preset = (AUTO_SWITCHER_PRESETS as readonly string[]).includes(row?.preset ?? "")
    ? (row!.preset as AutoSwitcherPreset)
    : AUTO_SWITCHER_DEFAULT_PRESET;
  const live = autoSwitcherLiveScenesSchema.safeParse(row?.live_scenes);
  // In the 2-scene model a stored low scene is not used; show it as empty.
  const lowUsed = row?.scene_model !== "two";
  return {
    enabled: row?.enabled ?? false,
    preset,
    custom_settings: row?.custom_settings == null ? null : resolveSettings("custom", row.custom_settings),
    live_scenes: live.success ? live.data : [],
    scene_degraded_uuid: lowUsed ? (row?.scene_degraded_uuid ?? null) : null,
    scene_degraded_name: lowUsed ? (row?.scene_degraded_name ?? null) : null,
    scene_offline_uuid: row?.scene_offline_uuid ?? null,
    scene_offline_name: row?.scene_offline_name ?? null,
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

/**
 * The columns a save writes: the form, plus the kept columns the old switcher
 * and rest-api still read. scene_live_* is the first live scene; scene_model
 * is "three" only when a bad-connection scene is set.
 */
export function autoSwitcherFormToRow(values: AutoSwitcherFormValues) {
  const first = values.live_scenes[0];
  return {
    ...values,
    scene_live_uuid: first?.uuid ?? null,
    scene_live_name: first?.name ?? null,
    scene_model: values.scene_degraded_uuid ? ("three" as const) : ("two" as const),
    scene_degraded_name: values.scene_degraded_uuid ? values.scene_degraded_name : null,
  };
}
