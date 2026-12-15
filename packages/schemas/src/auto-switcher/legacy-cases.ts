import type { AutoSwitcherConvertedFields, AutoSwitcherLegacyFields, AutoSwitcherSettings } from "./settings";

// Old configs and what they convert to. settings.test.ts runs them through
// convertLegacyConfig() and writes the same cases into
// supabase/tests/database/auto_switcher_legacy_config.test.sql for the SQL
// twin used by the backfill, so the two can't drift.

export interface LegacyCase {
  name: string;
  input: Required<AutoSwitcherLegacyFields>;
  expected: AutoSwitcherConvertedFields;
}

const MOVE: AutoSwitcherSettings = {
  low_bitrate_kbps: 450,
  min_fps: 12,
  max_drop_pct: 3,
  rtt_limit_ms: 0,
  fallback_after_s: 4,
  offline_grace_s: 3,
  recover_after_s: 6,
  startup_after_s: 4,
  min_scene_time_s: 8,
  flap_backoff_max: 4,
};

/** Old thresholds with one value per kind of poll. */
function old(b: number, rtt: number, loss: number, trigger: number, recover: number, startup: number, offline: number) {
  return {
    bitrate_min_kbps: b,
    rtt_max_ms: rtt,
    loss_max_pct: loss,
    bitrate_trigger_polls: trigger,
    rtt_trigger_polls: trigger,
    loss_trigger_polls: trigger,
    bitrate_recover_polls: recover,
    rtt_recover_polls: recover,
    loss_recover_polls: recover,
    bitrate_startup_polls: startup,
    rtt_startup_polls: startup,
    loss_startup_polls: startup,
    offline_timeout_seconds: offline,
  };
}

const LIVE = { scene_live_uuid: "live-uuid", scene_live_name: "Live" };
const LIVE_SCENES = [{ uuid: "live-uuid", name: "Live" }];

function simple(preset: string, thresholds: unknown = null) {
  return { mode: "simple", sensitivity_preset: preset, advanced_thresholds: thresholds, ...LIVE };
}
function advanced(thresholds: unknown, preset = "balanced") {
  return { mode: "advanced", sensitivity_preset: preset, advanced_thresholds: thresholds, ...LIVE };
}

export const LEGACY_CASES: LegacyCase[] = [
  { name: "fast becomes city", input: simple("fast"), expected: { preset: "city", custom_settings: null, live_scenes: LIVE_SCENES } },
  { name: "balanced becomes move", input: simple("balanced"), expected: { preset: "move", custom_settings: null, live_scenes: LIVE_SCENES } },
  { name: "relaxed becomes remote", input: simple("relaxed"), expected: { preset: "remote", custom_settings: null, live_scenes: LIVE_SCENES } },
  { name: "an unknown preset becomes move", input: simple("weird"), expected: { preset: "move", custom_settings: null, live_scenes: LIVE_SCENES } },
  {
    name: "advanced with the old relaxed numbers",
    input: advanced(old(300, 2000, 2, 6, 15, 8, 10)),
    expected: {
      preset: "custom",
      custom_settings: { ...MOVE, low_bitrate_kbps: 300, max_drop_pct: 2, rtt_limit_ms: 2000, fallback_after_s: 6, offline_grace_s: 6, recover_after_s: 15, startup_after_s: 8 },
      live_scenes: LIVE_SCENES,
    },
  },
  {
    name: "advanced with the old balanced numbers",
    input: advanced(old(500, 1500, 1, 4, 8, 6, 7)),
    expected: {
      preset: "custom",
      custom_settings: { ...MOVE, low_bitrate_kbps: 500, max_drop_pct: 1, rtt_limit_ms: 1500, fallback_after_s: 4, offline_grace_s: 3, recover_after_s: 8, startup_after_s: 6 },
      live_scenes: LIVE_SCENES,
    },
  },
  {
    name: "advanced with the old fast numbers keeps a fractional drop limit",
    input: advanced(old(600, 1000, 0.5, 2, 5, 4, 5)),
    expected: {
      preset: "custom",
      custom_settings: { ...MOVE, low_bitrate_kbps: 600, max_drop_pct: 0.5, rtt_limit_ms: 1000, fallback_after_s: 2, offline_grace_s: 1, recover_after_s: 5, startup_after_s: 4 },
      live_scenes: LIVE_SCENES,
    },
  },
  {
    name: "fallback takes the quickest trigger, recover and startup the slowest",
    input: advanced({
      ...old(500, 1500, 1, 4, 8, 6, 7),
      bitrate_trigger_polls: 3,
      rtt_trigger_polls: 5,
      loss_trigger_polls: 2,
      bitrate_recover_polls: 4,
      rtt_recover_polls: 9,
      loss_recover_polls: 7,
      bitrate_startup_polls: 1,
      rtt_startup_polls: 2,
      loss_startup_polls: 3,
    }),
    expected: {
      preset: "custom",
      custom_settings: { ...MOVE, low_bitrate_kbps: 500, max_drop_pct: 1, rtt_limit_ms: 1500, fallback_after_s: 2, offline_grace_s: 3, recover_after_s: 9, startup_after_s: 3 },
      live_scenes: LIVE_SCENES,
    },
  },
  {
    name: "values above the new ranges are clamped",
    input: advanced(old(50000, 20000, 80, 120, 300, 120, 60)),
    expected: {
      preset: "custom",
      custom_settings: { ...MOVE, low_bitrate_kbps: 20000, max_drop_pct: 50, rtt_limit_ms: 10000, fallback_after_s: 60, offline_grace_s: 56, recover_after_s: 300, startup_after_s: 120 },
      live_scenes: LIVE_SCENES,
    },
  },
  {
    name: "values below the new ranges are clamped; rtt 0 and bitrate 0 are off",
    input: advanced(old(0, 0, 0, 1, 1, 1, 2)),
    expected: {
      preset: "custom",
      custom_settings: { ...MOVE, low_bitrate_kbps: 0, max_drop_pct: 0, rtt_limit_ms: 0, fallback_after_s: 1, offline_grace_s: 0, recover_after_s: 2, startup_after_s: 1 },
      live_scenes: LIVE_SCENES,
    },
  },
  {
    name: "a small rtt limit is raised to 50 ms",
    input: advanced(old(500, 20, 1, 4, 8, 6, 7)),
    expected: {
      preset: "custom",
      custom_settings: { ...MOVE, low_bitrate_kbps: 500, max_drop_pct: 1, rtt_limit_ms: 50, fallback_after_s: 4, offline_grace_s: 3, recover_after_s: 8, startup_after_s: 6 },
      live_scenes: LIVE_SCENES,
    },
  },
  {
    name: "missing and non-numeric fields take move",
    input: advanced({ bitrate_min_kbps: 700, rtt_max_ms: "fast", loss_trigger_polls: null, rtt_trigger_polls: 9 }),
    expected: {
      preset: "custom",
      custom_settings: { ...MOVE, low_bitrate_kbps: 700, fallback_after_s: 9 },
      live_scenes: LIVE_SCENES,
    },
  },
  {
    name: "advanced without thresholds keeps the mapped preset",
    input: advanced(null, "fast"),
    expected: { preset: "city", custom_settings: null, live_scenes: LIVE_SCENES },
  },
  {
    name: "thresholds that are not an object are ignored",
    input: advanced([1, 2, 3], "relaxed"),
    expected: { preset: "remote", custom_settings: null, live_scenes: LIVE_SCENES },
  },
  {
    name: "simple mode keeps old thresholds as custom values",
    input: simple("fast", old(500, 1500, 1, 4, 8, 6, 7)),
    expected: {
      preset: "city",
      custom_settings: { ...MOVE, low_bitrate_kbps: 500, max_drop_pct: 1, rtt_limit_ms: 1500, fallback_after_s: 4, offline_grace_s: 3, recover_after_s: 8, startup_after_s: 6 },
      live_scenes: LIVE_SCENES,
    },
  },
  {
    name: "no live scene gives an empty list",
    input: { ...simple("balanced"), scene_live_uuid: null, scene_live_name: "ignored" },
    expected: { preset: "move", custom_settings: null, live_scenes: [] },
  },
  {
    name: "an empty live scene uuid counts as no live scene",
    input: { ...simple("balanced"), scene_live_uuid: "" },
    expected: { preset: "move", custom_settings: null, live_scenes: [] },
  },
  {
    name: "an empty mode and preset give move",
    input: { ...simple(""), mode: "" },
    expected: { preset: "move", custom_settings: null, live_scenes: LIVE_SCENES },
  },
  {
    name: "a live scene without a name keeps a null name",
    input: { ...simple("balanced"), scene_live_name: null },
    expected: { preset: "move", custom_settings: null, live_scenes: [{ uuid: "live-uuid", name: null }] },
  },
];
