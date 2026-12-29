import { describe, expect, test } from "bun:test";
import { autoSwitcherConfigSchema, resolveAutoSwitcherThresholds } from "./auto-switcher";
import { AUTO_SWITCHER_PLACE_PRESETS, AUTO_SWITCHER_PRESET_SETTINGS as P } from "./constants";
import {
  autoSwitcherFormSchema,
  autoSwitcherFormToRow,
  autoSwitcherPresetFormSchema,
  autoSwitcherPresetToRow,
  defaultsFrom,
  presetDefaultsFrom,
  type AutoSwitcherFormValues,
} from "./form";
import { applyFrozenTime, convertLegacyConfig, ownSettings, placeOf } from "./settings";

describe("placeOf", () => {
  test("a place preset is its own place", () => {
    expect(placeOf("city", null)).toBe("city");
    expect(placeOf("toString", null)).toBeNull();
  });

  test("custom values that differ only in the frozen time belong to the place", () => {
    expect(placeOf("custom", { ...P.city, fallback_after_s: 7, offline_grace_s: 7 })).toBe("city");
    expect(placeOf("custom", { ...P.remote, fallback_after_s: 1 })).toBe("remote");
  });

  test("any other change is own values", () => {
    expect(placeOf("custom", { ...P.city, min_fps: 25 })).toBeNull();
  });
});

describe("ownSettings", () => {
  test("valid values that match no place", () => {
    expect(ownSettings({ ...P.move, min_fps: 25 })).toEqual({ ...P.move, min_fps: 25 });
    expect(ownSettings({ ...P.city, fallback_after_s: 9 })).toBeNull();
    expect(ownSettings({ ...P.move, min_fps: 999 })).toBeNull();
    expect(ownSettings(null)).toBeNull();
  });
});

describe("applyFrozenTime", () => {
  test("seeds custom from the place and sets both values", () => {
    expect(applyFrozenTime("city", null, 8)).toEqual({
      preset: "custom",
      custom_settings: { ...P.city, fallback_after_s: 8, offline_grace_s: 8 },
    });
  });

  test("the place's own number returns to the plain place and drops the changed copy", () => {
    const copy = { ...P.city, fallback_after_s: 8, offline_grace_s: 8 };
    expect(applyFrozenTime("custom", copy, P.city.fallback_after_s)).toEqual({ preset: "city", custom_settings: null });
  });

  test("on a place, the place's own number keeps the user's own values", () => {
    const own = { ...P.move, min_fps: 25 };
    expect(applyFrozenTime("city", own, P.city.fallback_after_s)).toEqual({ preset: "city", custom_settings: own });
  });

  test("own values stay custom, seeded from themselves", () => {
    const own = { ...P.move, min_fps: 25 };
    expect(applyFrozenTime("custom", own, 4)).toEqual({
      preset: "custom",
      custom_settings: { ...own, fallback_after_s: 4, offline_grace_s: 4 },
    });
  });
});

const valid = (over: Partial<AutoSwitcherFormValues> = {}): AutoSwitcherFormValues => ({
  ...defaultsFrom(null),
  enabled: true,
  live_scenes: [{ uuid: "live-1", name: "Live" }],
  scene_offline_uuid: "off-1",
  ...over,
});
const messages = (v: AutoSwitcherFormValues) => {
  const r = autoSwitcherFormSchema.safeParse(v);
  return r.success ? [] : r.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`);
};

describe("form validation", () => {
  test("a complete form passes", () => {
    expect(messages(valid())).toEqual([]);
    expect(messages(valid({ scene_degraded_uuid: "low-1" }))).toEqual([]);
  });

  test("enabled needs a live scene and a connection-lost scene", () => {
    expect(messages(valid({ live_scenes: [], scene_offline_uuid: null }))).toEqual([
      "live_scenes: Pick the scene you stream from.",
      "scene_offline_uuid: Pick a scene for when the connection is lost.",
    ]);
  });

  test("off saves without scenes", () => {
    expect(messages(valid({ enabled: false, live_scenes: [], scene_offline_uuid: null }))).toEqual([]);
  });

  test("no scene in two roles, no duplicate live scenes", () => {
    const two = [
      { uuid: "live-1", name: "Live" },
      { uuid: "live-1", name: "Live" },
    ];
    expect(messages(valid({ live_scenes: two }))).toEqual([
      "live_scenes.1: This scene is in the list twice. Remove one.",
    ]);
    expect(messages(valid({ scene_degraded_uuid: "live-1" }))).toEqual([
      "scene_degraded_uuid: This is also a live scene. Pick another scene.",
    ]);
    expect(messages(valid({ scene_offline_uuid: "live-1" }))).toEqual([
      "scene_offline_uuid: This is also a live scene. Pick another scene.",
    ]);
    expect(messages(valid({ scene_degraded_uuid: "off-1" }))).toEqual([
      "scene_offline_uuid: This is also the bad-connection scene. Pick another scene.",
    ]);
  });

  test("custom needs its values, and they must be in range", () => {
    expect(messages(valid({ preset: "custom", custom_settings: null }))).toEqual([
      "custom_settings: Pick a place, or set your own values.",
    ]);
    expect(messages(valid({ preset: "custom", custom_settings: { ...P.move, fallback_after_s: 0 } }))[0]).toStartWith(
      "custom_settings.fallback_after_s",
    );
  });

  test("names and ids are at most 200 long", () => {
    const long = "x".repeat(201);
    expect(messages(valid({ scene_offline_name: long }))[0]).toStartWith("scene_offline_name");
    expect(messages(valid({ live_scenes: [{ uuid: "a", name: long }] }))[0]).toStartWith("live_scenes.0.name");
  });

  test("a hidden part never blocks a save", () => {
    const long = "x".repeat(500);
    // Switcher off: nothing below the switch applies.
    expect(
      messages(
        valid({
          enabled: false,
          live_scenes: [],
          auto_stop_enabled: true,
          auto_stop_minutes: 0,
          preset: "custom",
          custom_settings: null,
        }),
      ),
    ).toEqual([]);
    // Options off: their values are not checked.
    expect(messages(valid({ auto_stop_enabled: false, auto_stop_minutes: 0 }))).toEqual([]);
    expect(messages(valid({ chat_notices_enabled: false, chat_template_offline: long }))).toEqual([]);
    expect(messages(valid({ warning_source_enabled: false, warning_source_name: long }))).toEqual([]);
    // A place picked: stored custom values are not checked.
    expect(messages(valid({ preset: "city", custom_settings: { ...P.move, rtt_limit_ms: 30 } }))).toEqual([]);
  });

  test("the same values are checked when they apply", () => {
    expect(messages(valid({ auto_stop_enabled: true, auto_stop_minutes: 0 }))[0]).toStartWith("auto_stop_minutes");
    expect(messages(valid({ chat_notices_enabled: true, chat_template_offline: "x".repeat(401) }))).toEqual([
      "chat_template_offline: 400 characters at most.",
    ]);
    expect(messages(valid({ preset: "custom", custom_settings: { ...P.move, rtt_limit_ms: 30 } }))[0]).toStartWith(
      "custom_settings.rtt_limit_ms",
    );
  });

  test("more than 20 live scenes fails", () => {
    const many = Array.from({ length: 21 }, (_, i) => ({ uuid: `s${i}`, name: null }));
    expect(autoSwitcherFormSchema.safeParse(valid({ live_scenes: many })).success).toBe(false);
  });
});

describe("defaultsFrom", () => {
  test("a fresh form is On the move with no scenes", () => {
    expect(defaultsFrom(null)).toMatchObject({ preset: "move", custom_settings: null, live_scenes: [] });
  });

  test("reads the new columns and keeps custom values on a place", () => {
    const d = defaultsFrom({
      preset: "city",
      custom_settings: { min_fps: 30 },
      live_scenes: [{ uuid: "a", name: "A" }],
    });
    expect(d).toMatchObject({
      preset: "city",
      custom_settings: { ...P.move, min_fps: 30 },
      live_scenes: [{ uuid: "a", name: "A" }],
    });
  });

  test("custom without readable values loads as On the move", () => {
    expect(defaultsFrom({ preset: "custom", custom_settings: null })).toMatchObject({
      preset: "move",
      custom_settings: null,
    });
    expect(defaultsFrom({ preset: "custom", custom_settings: "x" })).toMatchObject({
      preset: "move",
      custom_settings: null,
    });
    expect(defaultsFrom({ preset: "custom", custom_settings: { min_fps: 999 } })).toMatchObject({
      preset: "move",
      custom_settings: null,
    });
    expect(defaultsFrom({ preset: "custom", custom_settings: { min_fps: 25 } })).toMatchObject({
      preset: "custom",
      custom_settings: { ...P.move, min_fps: 25 },
    });
  });

  test("an unknown preset or broken live scenes fall back", () => {
    expect(defaultsFrom({ preset: "balanced", live_scenes: "nope" })).toMatchObject({
      preset: "move",
      live_scenes: [],
    });
  });

  test("a camera name without its key is no pin", () => {
    const pinned = { pinned_stream_key_id: "k1", pinned_stream_key_label: "Cam A" };
    expect(defaultsFrom(pinned)).toMatchObject(pinned);
    expect(defaultsFrom({ pinned_stream_key_label: "Cam A" })).toMatchObject({ pinned_stream_key_id: null, pinned_stream_key_label: null });
  });

  test("the 2-scene model shows no bad-connection scene", () => {
    expect(defaultsFrom({ scene_model: "two", scene_degraded_uuid: "low" }).scene_degraded_uuid).toBeNull();
    expect(defaultsFrom({ scene_model: "three", scene_degraded_uuid: "low" }).scene_degraded_uuid).toBe("low");
  });
});

describe("autoSwitcherFormToRow", () => {
  test("first live scene and the scene model follow the form", () => {
    const row = autoSwitcherFormToRow(
      valid({
        live_scenes: [
          { uuid: "b", name: "B" },
          { uuid: "a", name: "A" },
        ],
        scene_degraded_uuid: "low",
        scene_degraded_name: "Low",
      }),
    );
    expect(row).toMatchObject({
      scene_live_uuid: "b",
      scene_live_name: "B",
      scene_model: "three",
      scene_degraded_name: "Low",
    });
    expect(autoSwitcherFormToRow(valid({ scene_degraded_name: "stale" }))).toMatchObject({
      scene_model: "two",
      scene_degraded_name: null,
    });
  });

  test("an out-of-range hidden auto stop is stored as the default", () => {
    expect(autoSwitcherFormToRow(valid({ auto_stop_enabled: false, auto_stop_minutes: 0 })).auto_stop_minutes).toBe(10);
    expect(autoSwitcherFormToRow(valid({ auto_stop_minutes: 30 })).auto_stop_minutes).toBe(30);
  });
});

const own = { ...P.city, offline_grace_s: 9 };

describe("autoSwitcherPresetFormSchema", () => {
  test("a place needs no own values, and keeps them when there are any", () => {
    expect(autoSwitcherPresetFormSchema.parse({ preset: "city", custom_settings: null })).toEqual({ preset: "city", custom_settings: null });
    expect(autoSwitcherPresetFormSchema.parse({ preset: "city", custom_settings: own }).custom_settings).toEqual(own);
  });

  test("custom needs own values, inside their ranges", () => {
    expect(autoSwitcherPresetFormSchema.safeParse({ preset: "custom", custom_settings: null }).success).toBe(false);
    expect(autoSwitcherPresetFormSchema.safeParse({ preset: "custom", custom_settings: { ...own, offline_grace_s: 61 } }).success).toBe(false);
    expect(autoSwitcherPresetFormSchema.safeParse({ preset: "custom", custom_settings: own }).success).toBe(true);
  });

  test("an unknown place is refused", () => {
    expect(autoSwitcherPresetFormSchema.safeParse({ preset: "balanced", custom_settings: null }).success).toBe(false);
  });
});

describe("presetDefaultsFrom", () => {
  test("no row, or an unknown place, loads the default place", () => {
    expect(presetDefaultsFrom(null)).toEqual({ preset: "move", custom_settings: null });
    expect(presetDefaultsFrom({ preset: "moon", custom_settings: null }).preset).toBe("move");
  });

  test("a stored place and own values load as they are", () => {
    expect(presetDefaultsFrom({ preset: "remote", custom_settings: own })).toEqual({ preset: "remote", custom_settings: own });
    expect(presetDefaultsFrom({ preset: "custom", custom_settings: own })).toEqual({ preset: "custom", custom_settings: own });
  });

  test("custom with unreadable values loads as the default place, which is what runs", () => {
    expect(presetDefaultsFrom({ preset: "custom", custom_settings: { low_bitrate_kbps: "x" } })).toEqual({
      preset: "move",
      custom_settings: null,
    });
  });
});

// the old TypeScript switcher reads the row a save writes: it skips a row that does
// not parse, and judges each second with these thresholds.
describe("the old columns a save writes", () => {
  const oldRow = (row: ReturnType<typeof autoSwitcherFormToRow>) =>
    autoSwitcherConfigSchema.parse({
      ...row,
      user_id: "0e0e0000-0000-4000-8000-0000000000a1",
      override_scene_uuid: null,
      override_scene_name: null,
      override_expires_at: null,
    });
  const oldThresholds = (over: Partial<AutoSwitcherFormValues>) =>
    resolveAutoSwitcherThresholds(oldRow(autoSwitcherFormToRow(valid(over))));

  for (const place of AUTO_SWITCHER_PLACE_PRESETS) {
    test(`${place}: the old switcher runs the numbers of the place`, () => {
      const s = P[place];
      expect(oldThresholds({ preset: place })).toEqual({
        bitrate_min_kbps: s.low_bitrate_kbps,
        rtt_max_ms: 60_000,
        loss_max_pct: s.max_drop_pct,
        bitrate_trigger_polls: s.fallback_after_s,
        rtt_trigger_polls: s.fallback_after_s,
        loss_trigger_polls: s.fallback_after_s,
        bitrate_recover_polls: s.recover_after_s,
        rtt_recover_polls: s.recover_after_s,
        loss_recover_polls: s.recover_after_s,
        bitrate_startup_polls: s.startup_after_s,
        rtt_startup_polls: s.startup_after_s,
        loss_startup_polls: s.startup_after_s,
        offline_timeout_seconds: s.offline_grace_s + 4,
      });
    });
  }

  test("a changed frozen time moves both the bad-connection and the no-picture wait", () => {
    const t = oldThresholds(applyFrozenTime("city", null, 9));
    expect(t).toMatchObject({ bitrate_trigger_polls: 9, loss_trigger_polls: 9, offline_timeout_seconds: 13 });
  });

  test("off means never bad, not always bad", () => {
    const off = { ...P.move, low_bitrate_kbps: 0, max_drop_pct: 0, rtt_limit_ms: 0 };
    expect(oldThresholds({ preset: "custom", custom_settings: off })).toMatchObject({
      bitrate_min_kbps: 0,
      loss_max_pct: 100,
      rtt_max_ms: 60_000,
    });
  });

  test("own values at the ends of their ranges still give a row the old switcher reads", () => {
    const most = {
      low_bitrate_kbps: 20000,
      min_fps: 60,
      max_drop_pct: 50,
      rtt_limit_ms: 10000,
      fallback_after_s: 60,
      offline_grace_s: 60,
      recover_after_s: 300,
      startup_after_s: 120,
      min_scene_time_s: 120,
      flap_backoff_max: 8,
    };
    const least = { ...most, fallback_after_s: 1, offline_grace_s: 0, recover_after_s: 2, startup_after_s: 1, rtt_limit_ms: 50 };
    expect(oldThresholds({ preset: "custom", custom_settings: most })).toMatchObject({
      bitrate_min_kbps: 20000,
      rtt_max_ms: 10000,
      loss_max_pct: 50,
      bitrate_trigger_polls: 60,
      bitrate_recover_polls: 300,
      bitrate_startup_polls: 120,
      offline_timeout_seconds: 60,
    });
    expect(oldThresholds({ preset: "custom", custom_settings: least })).toMatchObject({
      bitrate_trigger_polls: 1,
      offline_timeout_seconds: 4,
    });
  });

  test("a text or number that is hidden and out of range does not make it skip the row", () => {
    const long = "x".repeat(500);
    const values = valid({ chat_template_degraded: long, chat_template_offline: long, chat_template_recovered: long, auto_stop_minutes: 0.5 });
    const row = oldRow(autoSwitcherFormToRow(values));
    expect(row.chat_template_offline).toHaveLength(400);
    expect(row.auto_stop_minutes).toBe(10);
  });

  test("the nearest old preset goes along, for a reader without the thresholds", () => {
    const preset = (v: Partial<AutoSwitcherFormValues>) => autoSwitcherFormToRow(valid(v)).sensitivity_preset;
    expect(AUTO_SWITCHER_PLACE_PRESETS.map((p) => preset({ preset: p }))).toEqual(["fast", "fast", "balanced", "relaxed"]);
    expect(preset(applyFrozenTime("remote", null, 9))).toBe("relaxed");
    expect(preset({ preset: "custom", custom_settings: { ...P.remote, low_bitrate_kbps: 900 } })).toBe("balanced");
  });

  test("a place or frozen-time save writes the same old columns as the full form", () => {
    const values = applyFrozenTime("move", null, 7);
    const { mode, sensitivity_preset, advanced_thresholds } = autoSwitcherFormToRow(valid(values));
    expect(autoSwitcherPresetToRow(values)).toEqual({ ...values, mode, sensitivity_preset, advanced_thresholds });
  });

  // The migration's conversion must not run over rows saved with this form.
  test("converting the old columns back does not give the place again", () => {
    expect(convertLegacyConfig(autoSwitcherFormToRow(valid({ preset: "city" }))).preset).toBe("custom");
  });
});
