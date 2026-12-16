import { describe, expect, test } from "bun:test";
import { AUTO_SWITCHER_PRESET_SETTINGS as P } from "./constants";
import { autoSwitcherFormSchema, autoSwitcherFormToRow, defaultsFrom, type AutoSwitcherFormValues } from "./form";
import { applyFrozenTime, ownSettings, placeOf } from "./settings";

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

  test("never writes the old columns", () => {
    const row = autoSwitcherFormToRow(valid());
    for (const key of ["mode", "sensitivity_preset", "advanced_thresholds"]) expect(row).not.toHaveProperty(key);
  });
});
