import { afterAll, beforeEach, expect, mock, spyOn, test } from "bun:test";
import { defaultsFrom, PINNED_KEY_GONE } from "@repo/schemas/auto-switcher/form";
import { AUTO_SWITCHER_PRESET_SETTINGS } from "@repo/schemas/auto-switcher/constants";
import * as auth from "@/lib/auth";
import * as cloudObs from "@/lib/obs/cloud-obs-access";
import { PLAN_CHECK_FAILED } from "@/lib/plan-refusal";
import * as tracking from "@/lib/tracking/track";

// A save writes the new columns (preset, custom_settings, live_scenes) and the
// old ones that the old TypeScript switcher reads. Which numbers those hold is
// tested in packages/schemas/src/auto-switcher/form.test.ts.

let upserted: Record<string, unknown> | null = null;
/** The name of the user's one stream key, KEY. Null when it is gone. */
let keyName: string | null = "Cam A";
let pinError: { message: string } | null = null;
let presetUpdate: Record<string, unknown> | null = null;
let overrides: Record<string, unknown>[] = [];
let hasRow = true;
let hasPlan = true;
let planError: Error | null = null;

const KEY = "4e440000-0000-4000-8000-000000000031";
/** Answers the lookup of a stream key: only `user-1` has KEY. */
const database = {
  from() {
    const asked: Record<string, string> = {};
    const query = {
      select: () => query,
      eq: (column: string, value: string) => ((asked[column] = value), query),
      maybeSingle: async () => {
        const isTheirs = asked.user_id === "user-1" && asked.id === KEY && keyName !== null;
        return { data: isTheirs && !pinError ? { label: keyName } : null, error: pinError };
      },
    };
    return query;
  },
};

const spies = [
  spyOn(auth, "tryAuthContext").mockResolvedValue({ user: { id: "user-1" }, supabase: database } as never),
  spyOn(cloudObs, "getCloudObsAccess").mockImplementation(async () => {
    if (planError) throw planError;
    return { canAccess: hasPlan, canInteract: hasPlan } as never;
  }),
  spyOn(tracking, "track").mockResolvedValue(undefined),
];
afterAll(() => spies.forEach((spy) => spy.mockRestore()));

// Spread the real exports: bun shares module mocks across test files.
const realQueries = await import("@repo/supabase/queries/irl/auto-switcher");
mock.module("@repo/supabase/queries/irl/auto-switcher", () => ({
  ...realQueries,
  updateAutoSwitcherPreset: async (_c: unknown, userId: string, values: Record<string, unknown>) => {
    presetUpdate = values;
    return { data: hasRow ? { user_id: userId, ...values } : null, error: null };
  },
  updateSceneOverride: async (_c: unknown, userId: string, values: Record<string, unknown>) => {
    overrides.push(values);
    return { data: { user_id: userId, ...values }, error: null };
  },
  upsertAutoSwitcherConfig: async (_c: unknown, userId: string, values: Record<string, unknown>) => {
    upserted = values;
    return { data: { user_id: userId, ...values }, error: null };
  },
}));
const realWs = await import("@repo/ws-client");
mock.module("@repo/ws-client", () => ({ ...realWs, broadcastToUser: async () => ({ ok: true }) }));

const { clearSceneOverride, saveAutoSwitcherPreset, setSceneOverride, upsertAutoSwitcherConfig } = await import("./auto-switcher");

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
  keyName = "Cam A";
  pinError = null;
  presetUpdate = null;
  overrides = [];
  hasRow = true;
  hasPlan = true;
  planError = null;
});

test("saves nothing when the plan can't be read, and doesn't say there is none", async () => {
  planError = new Error("statement timeout");
  const answers = [
    await upsertAutoSwitcherConfig(form()),
    await saveAutoSwitcherPreset({ preset: "city", custom_settings: null }),
    await setSceneOverride("live-1", "Live", null),
  ];
  for (const answer of answers) expect(answer).toEqual({ ok: false, error: PLAN_CHECK_FAILED });
  expect([upserted, presetUpdate, overrides]).toEqual([null, null, []]);
});

test("a place save writes the new columns, the first live scene and the old columns", async () => {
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
  const city = AUTO_SWITCHER_PRESET_SETTINGS.city;
  expect(upserted).toMatchObject({
    mode: "advanced",
    sensitivity_preset: "fast",
    advanced_thresholds: { bitrate_min_kbps: city.low_bitrate_kbps, bitrate_trigger_polls: city.fallback_after_s },
  });
});

test("custom values are kept on a place, and no low scene means two scenes", async () => {
  const custom = { ...AUTO_SWITCHER_PRESET_SETTINGS.city, fallback_after_s: 9, offline_grace_s: 9 };
  await upsertAutoSwitcherConfig(form({ preset: "remote", custom_settings: custom, scene_degraded_uuid: null }));
  expect(upserted).toMatchObject({ preset: "remote", custom_settings: custom, scene_model: "two", scene_degraded_name: null });
});

test("the picked camera is saved by its key, with the name that key has now", async () => {
  keyName = "Cam B";
  await upsertAutoSwitcherConfig(form({ pinned_stream_key_id: KEY, pinned_stream_key_label: "Cam A" }));
  expect(upserted).toMatchObject({ pinned_stream_key_id: KEY, pinned_stream_key_label: "Cam B" });
});

test("a camera that is gone, or somebody else's, saves nothing and says so", async () => {
  const refused = { ok: false, error: PINNED_KEY_GONE };
  expect(await upsertAutoSwitcherConfig(form({ pinned_stream_key_id: KEY.replace("31", "32") }))).toEqual(refused);
  keyName = null;
  expect(await upsertAutoSwitcherConfig(form({ pinned_stream_key_id: KEY }))).toEqual(refused);
  expect(upserted).toBeNull();
});

test("an invalid form saves nothing", async () => {
  const result = await upsertAutoSwitcherConfig(form({ scene_offline_uuid: "live-2" }));
  expect(result).toEqual({ ok: false, error: "This is also a live scene. Pick another scene." });
  expect(upserted).toBeNull();
});

test("a failed pin lookup saves nothing", async () => {
  pinError = { message: "down" };
  const result = await upsertAutoSwitcherConfig(form({ pinned_stream_key_id: KEY }));
  expect(result.ok).toBe(false);
  expect(upserted).toBeNull();
});

test("the deck save writes only the place, the custom values and the old columns that follow", async () => {
  const custom = { ...AUTO_SWITCHER_PRESET_SETTINGS.move, min_fps: 25 };
  const result = await saveAutoSwitcherPreset({ preset: "custom", custom_settings: custom });
  expect(result.ok).toBe(true);
  expect(presetUpdate).toMatchObject({ preset: "custom", custom_settings: custom, mode: "advanced" });
  expect(Object.keys(presetUpdate!).sort()).toEqual(
    ["advanced_thresholds", "custom_settings", "mode", "preset", "sensitivity_preset"],
  );
  expect(upserted).toBeNull();
});

test("the deck save needs a row and valid values", async () => {
  hasRow = false;
  expect((await saveAutoSwitcherPreset({ preset: "city", custom_settings: null })).error).toStartWith("Your switcher setup is missing something");
  presetUpdate = null;
  expect((await saveAutoSwitcherPreset({ preset: "custom", custom_settings: null })).ok).toBe(false);
  expect(presetUpdate).toBeNull();
});

test("without an active plan nothing is saved or held, but a hold can be released", async () => {
  hasPlan = false;
  const refused = [
    await upsertAutoSwitcherConfig(form()),
    await saveAutoSwitcherPreset({ preset: "city", custom_settings: null }),
    await setSceneOverride("live-1", "Live", null),
  ];
  for (const result of refused) expect(result).toEqual({ ok: false, error: cloudObs.NO_CLOUD_OBS_PLAN });
  expect([upserted, presetUpdate, overrides]).toEqual([null, null, []]);
  expect((await clearSceneOverride()).ok).toBe(true);
});
