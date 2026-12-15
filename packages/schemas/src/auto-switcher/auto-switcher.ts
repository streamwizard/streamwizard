import { z } from "zod";
import {
  AUTO_SWITCHER_PRESET_THRESHOLDS,
  AUTO_SWITCHER_SENSITIVITY_PRESETS,
  type AutoSwitcherSensitivityPreset,
} from "./constants";
import { autoSwitcherSettingsSchema } from "./settings";

// ─── Thresholds ──────────────────────────────────────────────────────────────
// One "poll" = one ingest stats sample = 1 second (the SRT sampler reports at
// 1 Hz). Fallback fires when ANY metric has been bad for its trigger_polls;
// recovery requires ALL metrics good for their recover_polls.
//
// The `loss_*` fields are named for the raw-loss metric they originally read,
// but the engine judges them against `drop_pct` — SRT packets the receiver gave
// up on, i.e. damage the viewer actually sees. Raw `loss_pct` (pktRcvLoss before
// retransmission) routinely sits at several percent on a healthy cellular link
// because the 4 s ingest buffer recovers it, so it was never a fault signal.
// Field names are kept so existing `advanced_thresholds` JSON keeps parsing.

export const autoSwitcherThresholdsSchema = z.object({
  bitrate_min_kbps: z.number().int().min(0),
  rtt_max_ms: z.number().int().min(0),
  loss_max_pct: z.number().min(0).max(100),

  bitrate_trigger_polls: z.number().int().min(1).max(120),
  rtt_trigger_polls: z.number().int().min(1).max(120),
  loss_trigger_polls: z.number().int().min(1).max(120),

  bitrate_recover_polls: z.number().int().min(1).max(300),
  rtt_recover_polls: z.number().int().min(1).max(300),
  loss_recover_polls: z.number().int().min(1).max(300),

  bitrate_startup_polls: z.number().int().min(1).max(120),
  rtt_startup_polls: z.number().int().min(1).max(120),
  loss_startup_polls: z.number().int().min(1).max(120),

  offline_timeout_seconds: z.number().int().min(2).max(60),
});

export type AutoSwitcherThresholds = z.infer<typeof autoSwitcherThresholdsSchema>;

// Presets live in ./constants (no zod, so the marketing demo can import them
// cheaply); import them from @repo/schemas/auto-switcher/constants.

// ─── Config row ──────────────────────────────────────────────────────────────
// Mirrors public.obs_auto_switcher_configs. Used by the web server actions to
// validate writes and by the engine to parse config pushes off the ws feed.

export const autoSwitcherSceneModelSchema = z.enum(["two", "three"]);
export const autoSwitcherModeSchema = z.enum(["simple", "advanced"]);

export const autoSwitcherConfigSchema = z.object({
  user_id: z.string().uuid(),
  enabled: z.boolean(),
  mode: autoSwitcherModeSchema,
  scene_model: autoSwitcherSceneModelSchema,
  scene_live_uuid: z.string().nullable(),
  scene_live_name: z.string().nullable(),
  scene_degraded_uuid: z.string().nullable(),
  scene_degraded_name: z.string().nullable(),
  scene_offline_uuid: z.string().nullable(),
  scene_offline_name: z.string().nullable(),
  sensitivity_preset: z.enum(AUTO_SWITCHER_SENSITIVITY_PRESETS),
  advanced_thresholds: autoSwitcherThresholdsSchema.nullable(),
  pinned_stream_key_label: z.string().nullable(),
  log_events_enabled: z.boolean(),
  chat_notices_enabled: z.boolean(),
  chat_template_degraded: z.string().max(400),
  chat_template_offline: z.string().max(400),
  chat_template_recovered: z.string().max(400),
  warning_source_enabled: z.boolean(),
  warning_source_uuid: z.string().nullable(),
  warning_source_name: z.string().nullable(),
  auto_stop_enabled: z.boolean(),
  auto_stop_minutes: z.number().int().min(1).max(120),
  override_scene_uuid: z.string().nullable(),
  override_scene_name: z.string().nullable(),
  override_expires_at: z.string().nullable(),
});

export type AutoSwitcherConfig = z.infer<typeof autoSwitcherConfigSchema>;

/**
 * Thresholds the engine actually runs with, after preset/advanced resolution.
 * A preset is scaled to the session's latency budget when the sample states
 * one (`latency_ms`); advanced thresholds are the user's own numbers and stay.
 */
export function resolveAutoSwitcherThresholds(
  config: {
    mode: AutoSwitcherConfig["mode"];
    sensitivity_preset: AutoSwitcherSensitivityPreset;
    advanced_thresholds: unknown;
  },
  latencyMs?: number,
): AutoSwitcherThresholds {
  if (config.mode === "advanced") {
    const parsed = autoSwitcherThresholdsSchema.safeParse(config.advanced_thresholds);
    if (parsed.success) return parsed.data;
  }
  const preset = AUTO_SWITCHER_PRESET_THRESHOLDS[config.sensitivity_preset];
  return latencyMs === undefined ? preset : scaleThresholdsToLatency(preset, latencyMs);
}

/** The ingest buffer the presets were tuned against (SRT's 4 s). */
const PRESET_LATENCY_MS = 4000;
/**
 * The budgets scaling follows: StreamWizard Live's smallest, and twice SRT's
 * 4 s. A stated value outside is taken as the nearest, so a bad sample can't
 * scale the thresholds to nothing or to minutes.
 */
const MIN_LATENCY_MS = 800;
const MAX_LATENCY_MS = 8000;

/**
 * Preset thresholds for a session with a `latencyMs` budget. The presets'
 * RTT limit and trigger streaks are the 4 s buffer times a factor (repair
 * needs several RTTs inside the budget; a bad sample shows on screen one
 * budget later), so they scale by latencyMs / 4000. Loss, bitrate, recover,
 * startup and offline values don't depend on the buffer and stay.
 */
export function scaleThresholdsToLatency(t: AutoSwitcherThresholds, latencyMs: number): AutoSwitcherThresholds {
  // 0, negative or NaN states no budget: the preset as it is.
  if (!(latencyMs > 0)) return t;
  const factor = Math.min(Math.max(latencyMs, MIN_LATENCY_MS), MAX_LATENCY_MS) / PRESET_LATENCY_MS;
  const polls = (n: number) => Math.min(120, Math.max(1, Math.round(n * factor)));
  return {
    ...t,
    rtt_max_ms: Math.round(t.rtt_max_ms * factor),
    bitrate_trigger_polls: polls(t.bitrate_trigger_polls),
    rtt_trigger_polls: polls(t.rtt_trigger_polls),
    loss_trigger_polls: polls(t.loss_trigger_polls),
  };
}

// ─── Live status payload (streamwizard.auto_switcher_status) ────────────────
// Pushed by the engine into the user's ws-server room on every state change
// plus a 5s heartbeat while armed; rendered by the Auto Switcher status card.

// paused, blind and privacy come from the new switcher (§17.5); the old one
// never sends them.
export const autoSwitcherStateSchema = z.enum([
  "idle",
  "startup",
  "live",
  "degraded",
  "offline",
  "override",
  "paused",
  "blind",
  "privacy",
]);
export type AutoSwitcherState = z.infer<typeof autoSwitcherStateSchema>;

export const autoSwitcherSwitchReasonSchema = z.enum([
  "auto_fallback",
  "auto_recover",
  "auto_offline",
  "auto_stop",
  "override",
  "manual",
]);
export type AutoSwitcherSwitchReason = z.infer<typeof autoSwitcherSwitchReasonSchema>;

export const autoSwitcherSwitchEntrySchema = z.object({
  at: z.number(), // epoch ms
  from_scene: z.string().nullable(), // scene names for humans; uuids drive OBS
  to_scene: z.string(),
  reason: autoSwitcherSwitchReasonSchema,
  detail: z.string(),
  session_id: z.string().nullable(),
  label: z.string().nullable(),
});
export type AutoSwitcherSwitchEntry = z.infer<typeof autoSwitcherSwitchEntrySchema>;

const metricStreakSchema = z.object({ bad: z.number(), good: z.number() });

// Last ingest sample the engine judged against the thresholds. Every field is
// nullable because RTMP only reports throughput — the SRT transport metrics
// genuinely never arrive — and the whole object is null before the first
// sample of a session.
//
// Deliberately NOT part of the publish dirty-check (see statusKey() in
// user-monitor.ts): kbps changes every second, so keying on it would publish at
// 1 Hz forever and defeat the mechanism. Consumers get fresh numbers on every
// status they receive — 1 Hz while a streak is building, every 5s otherwise.
const autoSwitcherLatestSampleSchema = z.object({
  kbps: z.number().nullable(),
  rtt_ms: z.number().nullable(),
  loss_pct: z.number().nullable(),
  /** Epoch ms the engine processed the sample. */
  at: z.number(),
});

export type AutoSwitcherLatestSample = z.infer<typeof autoSwitcherLatestSampleSchema>;

// ─── New switcher status fields (§17.7) ─────────────────────────────────────
// All optional: the old service doesn't send them, and old clients ignore them.
// Shared contract with the Rust switcher; keep these names.

const signalSchema = z.object({ value: z.number().nullable(), limit: z.number().nullable(), bad: z.boolean() });

export const autoSwitcherStatusModeSchema = z.enum(["auto", "paused", "hold", "privacy", "unconfigured", "obs_unavailable"]);
export const autoSwitcherVerdictSchema = z.enum(["good", "poor", "gone", "checking", "blind"]);

const autoSwitcherStatusV2Fields = {
  mode: autoSwitcherStatusModeSchema.optional(),
  verdict: autoSwitcherVerdictSchema.nullable().optional(),
  actual_scene: z
    .object({ uuid: z.string(), name: z.string().nullable(), kind: z.enum(["live", "low", "offline", "other"]) })
    .nullable()
    .optional(),
  wanted_scene: z.object({ uuid: z.string(), name: z.string().nullable() }).nullable().optional(),
  progress: z
    .object({
      toward: z.enum(["fallback", "offline", "recover"]).nullable(),
      elapsed_ms: z.number(),
      needed_ms: z.number(),
    })
    .optional(),
  signals: z
    .object({
      bitrate: signalSchema,
      fps: signalSchema,
      drop: signalSchema,
      rtt: signalSchema,
      buffer_ms: z.number().nullable(),
      latency_ms: z.number().nullable(),
      feed_state: z.string().nullable(),
      links: z.number().nullable(),
      links_alive: z.number().nullable(),
    })
    .optional(),
  pause_reason: z.string().nullable().optional(),
  settings: autoSwitcherSettingsSchema.optional(),
};

export const autoSwitcherStatusSchema = z.object({
  ...autoSwitcherStatusV2Fields,
  state: autoSwitcherStateSchema,
  armed: z.boolean(),
  override: z
    .object({
      scene_uuid: z.string(),
      scene_name: z.string().nullable(),
      expires_at: z.string().nullable(),
    })
    .nullable(),
  selected_session: z
    .object({
      session_id: z.string(),
      label: z.string().nullable(),
    })
    .nullable(),
  streaks: z.object({
    bitrate: metricStreakSchema,
    rtt: metricStreakSchema,
    loss: metricStreakSchema,
  }),
  thresholds: autoSwitcherThresholdsSchema,
  /**
   * Whether the "unstable connection" source is currently visible in OBS. Stays
   * false when the warning source is disabled or unconfigured, so an overlay
   * mirroring this lights up in lockstep with what viewers actually see on
   * stream rather than with a condition they were never shown.
   */
  warning_shown: z.boolean(),
  latest: autoSwitcherLatestSampleSchema.nullable(),
  last_switch: autoSwitcherSwitchEntrySchema.nullable(),
  last_error: z.string().nullable(),
  offline_since: z.number().nullable(),
  auto_stop_deadline: z.number().nullable(),
});

export type AutoSwitcherStatus = z.infer<typeof autoSwitcherStatusSchema>;
