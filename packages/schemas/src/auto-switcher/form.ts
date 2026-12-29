import { z } from "zod";
import { guidSchema } from "../ids";
import { autoSwitcherConfigSchema } from "./auto-switcher";
import {
  AUTO_SWITCHER_CHAT_TEMPLATE_DEFAULTS,
  AUTO_SWITCHER_DEFAULT_PRESET,
  AUTO_SWITCHER_PRESETS,
  type AutoSwitcherPreset,
} from "./constants";
import {
  autoSwitcherLiveScenesSchema,
  autoSwitcherPresetSchema,
  autoSwitcherSettingsSchema,
  legacyColumnsFor,
  readCustomSettings,
  type AutoSwitcherSettings,
} from "./settings";

// The switcher settings form, shared by the streamer dashboard, the phone deck
// and web-admin's per-user editor so the three surfaces can't drift on
// validation, defaults or wording. preset, custom_settings and live_scenes are
// the source of truth; the old mode, sensitivity_preset and advanced_thresholds
// columns are written from them, because the old TypeScript switcher reads only those.

const presetFields = {
  preset: autoSwitcherPresetSchema,
  // Kept when the user goes back to a place, so it is not tied to preset.
  custom_settings: autoSwitcherSettingsSchema.nullable(),
};

function checkCustom(val: { preset: string; custom_settings: unknown }, ctx: z.RefinementCtx) {
  if (val.preset === "custom" && !val.custom_settings) {
    ctx.addIssue({ code: "custom", path: ["custom_settings"], message: "Pick a place, or set your own values." });
  }
}

/** What a place or frozen-time change writes (the phone deck and app): only the place and the custom values. */
export const autoSwitcherPresetFormSchema = z.object(presetFields).superRefine(checkCustom);
export type AutoSwitcherPresetFormValues = z.infer<typeof autoSwitcherPresetFormSchema>;

/** Runs `schema` on a value and reports its issues under `path`. */
function check(ctx: z.RefinementCtx, schema: z.ZodType, value: unknown, path: PropertyKey[]) {
  const result = schema.safeParse(value);
  if (result.success) return;
  for (const issue of result.error.issues)
    ctx.addIssue({ code: "custom", path: [...path, ...issue.path], message: issue.message });
}

const NAME = z.string().max(200, "200 characters at most.").nullable();
const sceneRef = z.object({ uuid: z.string(), name: z.string().nullable() });

// Everything the settings form edits. The hold fields live on the same row
// but are driven by the hold controls, not the form. Limits are checked only
// for what applies (switcher on, the option on, own values picked): a value
// in a hidden part must never block a save with nothing marked.
export const autoSwitcherFormSchema = autoSwitcherConfigSchema
  .pick({
    enabled: true,
    log_events_enabled: true,
    chat_notices_enabled: true,
    warning_source_enabled: true,
    auto_stop_enabled: true,
  })
  .extend({
    preset: autoSwitcherPresetSchema,
    // Kept when the user goes back to a place, so it is not tied to preset.
    custom_settings: z.custom<AutoSwitcherSettings | null>(
      (v) => v === null || (typeof v === "object" && !Array.isArray(v)),
    ),
    live_scenes: z.array(sceneRef),
    scene_degraded_uuid: z.string().nullable(),
    scene_degraded_name: z.string().nullable(),
    scene_offline_uuid: z.string().nullable(),
    scene_offline_name: z.string().nullable(),
    pinned_stream_key_id: guidSchema.nullable(),
    /** The name of that key when it was picked. A save writes the one it has now. */
    pinned_stream_key_label: z.string().nullable(),
    chat_template_degraded: z.string(),
    chat_template_offline: z.string(),
    chat_template_recovered: z.string(),
    warning_source_uuid: z.string().nullable(),
    warning_source_name: z.string().nullable(),
    auto_stop_minutes: z.number(),
  })
  .superRefine((val, ctx) => {
    if (!val.enabled) return;
    if (val.preset === "custom") {
      if (val.custom_settings) check(ctx, autoSwitcherSettingsSchema, val.custom_settings, ["custom_settings"]);
      else checkCustom(val, ctx);
    }
    check(ctx, autoSwitcherLiveScenesSchema, val.live_scenes, ["live_scenes"]);
    for (const key of [
      "scene_degraded_uuid",
      "scene_degraded_name",
      "scene_offline_uuid",
      "scene_offline_name",
      "pinned_stream_key_label",
    ] as const) {
      check(ctx, NAME, val[key], [key]);
    }
    const live = val.live_scenes.map((s) => s.uuid);
    const low = val.scene_degraded_uuid;
    const offline = val.scene_offline_uuid;
    if (live.length === 0) {
      ctx.addIssue({ code: "custom", path: ["live_scenes"], message: "Pick the scene you stream from." });
    }
    live.forEach((uuid, i) => {
      if (live.indexOf(uuid) < i) {
        ctx.addIssue({
          code: "custom",
          path: ["live_scenes", i],
          message: "This scene is in the list twice. Remove one.",
        });
      }
    });
    if (low && live.includes(low)) {
      ctx.addIssue({
        code: "custom",
        path: ["scene_degraded_uuid"],
        message: "This is also a live scene. Pick another scene.",
      });
    }
    if (!offline) {
      ctx.addIssue({
        code: "custom",
        path: ["scene_offline_uuid"],
        message: "Pick a scene for when the connection is lost.",
      });
    } else if (live.includes(offline)) {
      ctx.addIssue({
        code: "custom",
        path: ["scene_offline_uuid"],
        message: "This is also a live scene. Pick another scene.",
      });
    } else if (offline === low) {
      ctx.addIssue({
        code: "custom",
        path: ["scene_offline_uuid"],
        message: "This is also the bad-connection scene. Pick another scene.",
      });
    }
    if (val.warning_source_enabled) {
      if (!val.warning_source_uuid && !val.warning_source_name) {
        ctx.addIssue({
          code: "custom",
          path: ["warning_source_uuid"],
          message: "Pick the source to show as a warning.",
        });
      }
      check(ctx, NAME, val.warning_source_uuid, ["warning_source_uuid"]);
      check(ctx, NAME, val.warning_source_name, ["warning_source_name"]);
    }
    if (val.chat_notices_enabled) {
      for (const key of ["chat_template_degraded", "chat_template_offline", "chat_template_recovered"] as const) {
        check(ctx, z.string().max(400, "400 characters at most."), val[key], [key]);
      }
    }
    if (val.auto_stop_enabled) {
      check(ctx, z.number().int().min(1).max(120), val.auto_stop_minutes, ["auto_stop_minutes"]);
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
  pinned_stream_key_id?: string | null;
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
  /** The hold; read for what the page shows, never written by the form. */
  override_scene_uuid?: string | null;
  override_scene_name?: string | null;
  override_expires_at?: string | null;
}

/** The row's place and custom values, with the column defaults for no row. */
export function presetDefaultsFrom(
  row: Pick<AutoSwitcherConfigRowLike, "preset" | "custom_settings"> | null,
): AutoSwitcherPresetFormValues {
  const custom = readCustomSettings(row?.custom_settings);
  const stored = (AUTO_SWITCHER_PRESETS as readonly string[]).includes(row?.preset ?? "")
    ? (row!.preset as AutoSwitcherPreset)
    : AUTO_SWITCHER_DEFAULT_PRESET;
  // Custom without readable values runs as `move` (resolveSettings); load it so,
  // or it would block every save.
  return { preset: stored === "custom" && !custom ? AUTO_SWITCHER_DEFAULT_PRESET : stored, custom_settings: custom };
}

/** Maps a nullable config row to form defaults, mirroring the column defaults in SQL. */
export function defaultsFrom(row: AutoSwitcherConfigRowLike | null): AutoSwitcherFormValues {
  const live = autoSwitcherLiveScenesSchema.safeParse(row?.live_scenes);
  // In the 2-scene model a stored low scene is not used; show it as empty.
  const lowUsed = row?.scene_model !== "two";
  return {
    enabled: row?.enabled ?? false,
    ...presetDefaultsFrom(row),
    live_scenes: live.success ? live.data : [],
    scene_degraded_uuid: lowUsed ? (row?.scene_degraded_uuid ?? null) : null,
    scene_degraded_name: lowUsed ? (row?.scene_degraded_name ?? null) : null,
    scene_offline_uuid: row?.scene_offline_uuid ?? null,
    scene_offline_name: row?.scene_offline_name ?? null,
    pinned_stream_key_id: row?.pinned_stream_key_id ?? null,
    // A name without its key pins nothing: it was typed wrong, or the key is gone.
    pinned_stream_key_label: row?.pinned_stream_key_id ? (row.pinned_stream_key_label ?? null) : null,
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

/** The camera in "Only watch one camera" was removed while the form was open. */
export const PINNED_KEY_GONE = "The stream key of that camera is gone. Pick another one at \"Only watch one camera\".";

/** What a place or frozen-time save writes: the values, and the old columns that follow from them. */
export function autoSwitcherPresetToRow(values: AutoSwitcherPresetFormValues) {
  return { ...values, ...legacyColumnsFor(values.preset, values.custom_settings) };
}

/** The chat template limit the old TypeScript switcher checks; a longer one makes it skip the whole row. */
const template = (text: string) => text.slice(0, 400);

/**
 * The columns a save writes: the form, plus the old columns that
 * the old TypeScript switcher and the legacy conversion read. scene_live_* is the
 * first live scene; scene_model is "three" only when a bad-connection scene is
 * set. Values the form leaves unchecked while their option is off are brought
 * inside their limits here.
 */
export function autoSwitcherFormToRow(values: AutoSwitcherFormValues) {
  const first = values.live_scenes[0];
  return {
    ...values,
    ...legacyColumnsFor(values.preset, values.custom_settings),
    scene_live_uuid: first?.uuid ?? null,
    scene_live_name: first?.name ?? null,
    scene_model: values.scene_degraded_uuid ? ("three" as const) : ("two" as const),
    scene_degraded_name: values.scene_degraded_uuid ? values.scene_degraded_name : null,
    chat_template_degraded: template(values.chat_template_degraded),
    chat_template_offline: template(values.chat_template_offline),
    chat_template_recovered: template(values.chat_template_recovered),
    auto_stop_minutes:
      Number.isInteger(values.auto_stop_minutes) && values.auto_stop_minutes >= 1 && values.auto_stop_minutes <= 120
        ? values.auto_stop_minutes
        : 10,
  };
}
