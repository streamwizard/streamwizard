import { beforeEach, expect, mock, test } from "bun:test";
import { defaultsFrom } from "@repo/schemas/auto-switcher/form";
import { AUTO_SWITCHER_PRESET_SETTINGS } from "@repo/schemas/auto-switcher/constants";

// A save writes the new columns (preset, custom_settings, live_scenes), keeps
// scene_live_* and scene_model right for the readers that still use them, and
// leaves the old mode, sensitivity_preset and advanced_thresholds alone.

let upserted: Record<string, unknown> | null = null;
let keyIds: Record<string, string | null> = {};
let pinError: { message: string } | null = null;
let presetUpdate: Record<string, unknown> | null = null;
let hasRow = true;

// Spread the real exports: bun shares module mocks across test files.
const realAuth = await import("@/lib/auth");
mock.module("@/lib/auth", () => ({
  ...realAuth,
  tryAuthContext: async () => ({ user: { id: "user-1" }, supabase: {} }),
}));
const realQueries = await import("@repo/supabase/queries/irl/auto-switcher");
mock.module("@repo/supabase/queries/irl/auto-switcher", () => ({
  ...realQueries,
  selectStreamKeyIdByLabel: async (_c: unknown, _u: string, label: string) => ({ data: keyIds[label] ?? null, error: pinError }),
  updateAutoSwitcherPreset: async (_c: unknown, userId: string, values: Record<string, unknown>) => {
    presetUpdate = values;
    return { data: hasRow ? { user_id: userId, ...values } : null, error: null };
  },
  upsertAutoSwitcherConfig: async (_c: unknown, userId: string, values: Record<string, unknown>) => {
    upserted = values;
    return { data: { user_id: userId, ...values }, error: null };
  },
}));
const realWs = await import("@repo/ws-client");
mock.module("@repo/ws-client", () => ({ ...realWs, broadcastToUser: async () => ({ ok: true }) }));
const realTrack = await import("@/lib/tracking/track");
mock.module("@/lib/tracking/track", () => ({ ...realTrack, track: async () => {} }));

const { saveAutoSwitcherPreset, upsertAutoSwitcherConfig } = await import("./auto-switcher");

const form = (over: Record<string, unknown> = {}) => ({
  ...defaultsFrom(null),
  enabled: true,
  live_scenes: [
    { uuid: "live-1", name: "Live" },
    { uuid: "live-2", name: "Walk" },
  ],
  scene_offline_uuid: "off-1",
  scene_degraded_uuid: "low-1",
  ...over,
});

beforeEach(() => {
  upserted = null;
  keyIds = {};
  pinError = null;
  presetUpdate = null;
  hasRow = true;
});

test("a place save writes the new columns and the first live scene", async () => {
  expect((await upsertAutoSwitcherConfig(form({ preset: "city" }))).ok).toBe(true);
  expect(upserted).toMatchObject({
    preset: "city",
    custom_settings: null,
    live_scenes: [
      { uuid: "live-1", name: "Live" },
      { uuid: "live-2", name: "Walk" },
    ],
    scene_live_uuid: "live-1",
    scene_live_name: "Live",
    scene_model: "three",
    pinned_stream_key_id: null,
  });
  for (const key of ["mode", "sensitivity_preset", "advanced_thresholds"]) expect(upserted).not.toHaveProperty(key);
});

test("custom values are kept on a place, and no low scene means two scenes", async () => {
  const custom = { ...AUTO_SWITCHER_PRESET_SETTINGS.city, fallback_after_s: 9, offline_grace_s: 9 };
  await upsertAutoSwitcherConfig(form({ preset: "remote", custom_settings: custom, scene_degraded_uuid: null }));
  expect(upserted).toMatchObject({ preset: "remote", custom_settings: custom, scene_model: "two", scene_degraded_name: null });
});

test("the pin is looked up by label", async () => {
  keyIds = { "Cam A": "key-a" };
  await upsertAutoSwitcherConfig(form({ pinned_stream_key_label: "Cam A" }));
  expect(upserted).toMatchObject({ pinned_stream_key_id: "key-a", pinned_stream_key_label: "Cam A" });
});

test("an invalid form saves nothing", async () => {
  const result = await upsertAutoSwitcherConfig(form({ scene_offline_uuid: "live-2" }));
  expect(result).toEqual({ ok: false, error: "This is also a live scene. Pick another scene." });
  expect(upserted).toBeNull();
});

test("a failed pin lookup saves nothing", async () => {
  pinError = { message: "down" };
  const result = await upsertAutoSwitcherConfig(form({ pinned_stream_key_label: "Cam A" }));
  expect(result.ok).toBe(false);
  expect(upserted).toBeNull();
});

test("the deck save writes only preset and custom_settings", async () => {
  const custom = { ...AUTO_SWITCHER_PRESET_SETTINGS.move, min_fps: 25 };
  const result = await saveAutoSwitcherPreset({ preset: "custom", custom_settings: custom });
  expect(result.ok).toBe(true);
  expect(presetUpdate).toEqual({ preset: "custom", custom_settings: custom });
  expect(upserted).toBeNull();
});

test("the deck save needs a row and valid values", async () => {
  hasRow = false;
  expect((await saveAutoSwitcherPreset({ preset: "city", custom_settings: null })).error).toStartWith("Your switcher setup is missing something");
  presetUpdate = null;
  expect((await saveAutoSwitcherPreset({ preset: "custom", custom_settings: null })).ok).toBe(false);
  expect(presetUpdate).toBeNull();
});
