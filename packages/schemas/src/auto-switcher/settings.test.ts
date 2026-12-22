import { describe, expect, test } from "bun:test";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { autoSwitcherStatusSchema } from "./auto-switcher";
import { AUTO_SWITCHER_PLACE_PRESETS, AUTO_SWITCHER_PRESET_SETTINGS as P } from "./constants";
import { LEGACY_CASES } from "./legacy-cases";
import { autoSwitcherSettingsSchema, convertLegacyConfig, resolveSettings } from "./settings";

describe("presets", () => {
  test("every preset is inside the ranges", () => {
    for (const preset of AUTO_SWITCHER_PLACE_PRESETS) expect(autoSwitcherSettingsSchema.parse(P[preset])).toEqual(P[preset]);
  });

  test("the preset numbers", () => {
    expect(P.move).toEqual({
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
    });
    const column = (key: keyof typeof P.move) => AUTO_SWITCHER_PLACE_PRESETS.map((p) => P[p][key]);
    expect(column("low_bitrate_kbps")).toEqual([550, 500, 450, 350]);
    expect(column("fallback_after_s")).toEqual([3, 3, 4, 6]);
    expect(column("min_scene_time_s")).toEqual([5, 5, 8, 15]);
    expect(column("flap_backoff_max")).toEqual([2, 2, 4, 8]);
  });

  test("no bitrate limit sits near the app's floor stream (~630 kbps)", () => {
    for (const p of AUTO_SWITCHER_PLACE_PRESETS) expect(P[p].low_bitrate_kbps).toBeLessThanOrEqual(600);
  });
});

describe("resolveSettings", () => {
  test("a place preset gives its numbers, whatever custom holds", () => {
    expect(resolveSettings("remote", { min_fps: 30 })).toEqual(P.remote);
  });

  test("custom lays the stored values over move", () => {
    expect(resolveSettings("custom", { min_fps: 30, rtt_limit_ms: 800 })).toEqual({ ...P.move, min_fps: 30, rtt_limit_ms: 800 });
  });

  test("unreadable input falls back to move", () => {
    expect(resolveSettings("custom", null)).toEqual(P.move);
    expect(resolveSettings("custom", { min_fps: 999 })).toEqual(P.move);
    expect(resolveSettings("custom", { rtt_limit_ms: 20 })).toEqual(P.move);
    expect(resolveSettings(null, null)).toEqual(P.move);
    expect(resolveSettings("toString", null)).toEqual(P.move);
  });
});

describe("conversion of old configs", () => {
  for (const c of LEGACY_CASES) {
    test(c.name, () => {
      const converted = convertLegacyConfig(c.input);
      expect(converted).toEqual(c.expected);
      if (converted.custom_settings) autoSwitcherSettingsSchema.parse(converted.custom_settings);
      autoSwitcherSettingsSchema.parse(resolveSettings(converted.preset, converted.custom_settings));
    });
  }

  // The SQL twin used by the backfill is tested with the same cases. Rewrite
  // the file with UPDATE_SQL_CASES=1 bun test after changing a case.
  test("the pgTAP file holds exactly these cases", () => {
    const path = join(import.meta.dir, "../../../../supabase/tests/database/auto_switcher_legacy_config.test.sql");
    const sql = renderPgTap();
    if (process.env.UPDATE_SQL_CASES) writeFileSync(path, sql);
    expect(readFileSync(path, "utf8")).toBe(sql);
  });
});

describe("status", () => {
  test("an old status without the new fields still parses", () => {
    const old = {
      state: "live",
      armed: true,
      override: null,
      selected_session: null,
      streaks: { bitrate: { bad: 0, good: 1 }, rtt: { bad: 0, good: 1 }, loss: { bad: 0, good: 1 } },
      thresholds: {
        bitrate_min_kbps: 1,
        rtt_max_ms: 1,
        loss_max_pct: 1,
        bitrate_trigger_polls: 1,
        rtt_trigger_polls: 1,
        loss_trigger_polls: 1,
        bitrate_recover_polls: 1,
        rtt_recover_polls: 1,
        loss_recover_polls: 1,
        bitrate_startup_polls: 1,
        rtt_startup_polls: 1,
        loss_startup_polls: 1,
        offline_timeout_seconds: 5,
      },
      warning_shown: false,
      latest: null,
      last_switch: null,
      last_error: null,
      offline_since: null,
      auto_stop_deadline: null,
    };
    expect(autoSwitcherStatusSchema.safeParse(old).success).toBe(true);
    const signal = { value: 1, limit: null, bad: false };
    const full = {
      ...old,
      state: "blind",
      mode: "obs_unavailable",
      verdict: null,
      actual_scene: { uuid: "u", name: "Live", kind: "live" },
      wanted_scene: null,
      progress: { toward: null, elapsed_ms: 0, needed_ms: 0 },
      signals: { bitrate: signal, fps: signal, drop: signal, rtt: signal, buffer_ms: null, latency_ms: 2000, feed_state: "ok", links: 2, links_alive: 1 },
      pause_reason: null,
      settings: P.move,
    };
    expect(autoSwitcherStatusSchema.parse(full)).toEqual(full);
  });
});

const lit = (v: string | null) => (v === null ? "NULL" : `'${v.replaceAll("'", "''")}'`);
const json = (v: unknown) => (v === null ? "NULL" : `${lit(JSON.stringify(v))}::jsonb`);

function renderPgTap(): string {
  const lines = LEGACY_CASES.map((c) => {
    const i = c.input;
    const args = [lit(i.mode), lit(i.sensitivity_preset), json(i.advanced_thresholds), lit(i.scene_live_uuid), lit(i.scene_live_name)];
    return `SELECT is(\n  public.auto_switcher_legacy_config(${args.join(", ")}),\n  ${json(c.expected)},\n  ${lit(c.name)});`;
  });
  return [
    "-- GENERATED by packages/schemas/src/auto-switcher/settings.test.ts from",
    "-- legacy-cases.ts: the SQL conversion the backfill uses must give the same",
    "-- answer as convertLegacyConfig() for every case. Rewrite with",
    "-- UPDATE_SQL_CASES=1 bun test (in packages/schemas).",
    "-- Run: supabase test db --local",
    "BEGIN;",
    "CREATE EXTENSION IF NOT EXISTS pgtap WITH SCHEMA extensions;",
    `SELECT plan(${LEGACY_CASES.length});`,
    "",
    ...lines,
    "",
    "SELECT * FROM finish();",
    "ROLLBACK;",
    "",
  ].join("\n");
}
