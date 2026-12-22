import { afterAll, beforeEach, expect, mock, spyOn, test } from "bun:test";
import { defaultsFrom } from "@repo/schemas/auto-switcher/form";
import { AUTO_SWITCHER_PRESET_THRESHOLDS } from "@repo/schemas/auto-switcher/constants";
import * as auth from "@/lib/auth";
import * as tracking from "@/lib/tracking/track";

// The settings form still edits the old columns. A save must bring the new
// switcher's columns (SWIRL-486) along, or they go stale.

let upserted: Record<string, unknown> | null = null;
let keyIds: Record<string, string | null> = {};
let pinError: { message: string } | null = null;

const spies = [
  spyOn(auth, "tryAuthContext").mockResolvedValue({ user: { id: "user-1" }, supabase: {} } as never),
  spyOn(tracking, "track").mockResolvedValue(undefined),
];
afterAll(() => spies.forEach((spy) => spy.mockRestore()));

// Spread the real exports: bun shares module mocks across test files.
const realQueries = await import("@repo/supabase/queries/irl/auto-switcher");
mock.module("@repo/supabase/queries/irl/auto-switcher", () => ({
  ...realQueries,
  selectStreamKeyIdByLabel: async (_c: unknown, _u: string, label: string) => ({ data: keyIds[label] ?? null, error: pinError }),
  upsertAutoSwitcherConfig: async (_c: unknown, userId: string, values: Record<string, unknown>) => {
    upserted = values;
    return { data: { user_id: userId, ...values }, error: null };
  },
}));
const realWs = await import("@repo/ws-client");
mock.module("@repo/ws-client", () => ({ ...realWs, broadcastToUser: async () => ({ ok: true }) }));

const { upsertAutoSwitcherConfig } = await import("./auto-switcher");

const form = (over: Record<string, unknown> = {}) => ({
  ...defaultsFrom(null),
  enabled: true,
  scene_live_uuid: "live-1",
  scene_live_name: "Live",
  scene_offline_uuid: "off-1",
  scene_degraded_uuid: "low-1",
  ...over,
});

beforeEach(() => {
  upserted = null;
  keyIds = {};
  pinError = null;
});

test("a preset save writes the matching place preset and the live scene", async () => {
  expect((await upsertAutoSwitcherConfig(form({ sensitivity_preset: "fast" }))).ok).toBe(true);
  expect(upserted).toMatchObject({
    sensitivity_preset: "fast",
    preset: "city",
    custom_settings: null,
    live_scenes: [{ uuid: "live-1", name: "Live" }],
    pinned_stream_key_id: null,
  });
});

test("an advanced save writes custom settings and the pin by label", async () => {
  keyIds = { "Cam A": "key-a" };
  const thresholds = { ...AUTO_SWITCHER_PRESET_THRESHOLDS.balanced, bitrate_min_kbps: 700 };
  await upsertAutoSwitcherConfig(form({ mode: "advanced", advanced_thresholds: thresholds, pinned_stream_key_label: "Cam A" }));
  expect(upserted).toMatchObject({ preset: "custom", pinned_stream_key_id: "key-a", pinned_stream_key_label: "Cam A" });
  expect((upserted!.custom_settings as { low_bitrate_kbps: number }).low_bitrate_kbps).toBe(700);
});

test("a failed pin lookup saves nothing", async () => {
  pinError = { message: "down" };
  const result = await upsertAutoSwitcherConfig(form({ pinned_stream_key_label: "Cam A" }));
  expect(result.ok).toBe(false);
  expect(upserted).toBeNull();
});
