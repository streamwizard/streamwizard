import { describe, expect, it } from "bun:test";
import { AUTO_SWITCHER_PRESET_SETTINGS } from "@repo/schemas/auto-switcher/constants";
import type { AutoSwitcherConfigRow } from "@repo/supabase/queries/irl/auto-switcher";
import { applyPresetChange, userSwitcherView } from "./user-view";

// The phone app's read model and its place / frozen-time changes (SWIRL-491).

const NOW = Date.parse("2026-12-16T12:00:00Z");
const city = AUTO_SWITCHER_PRESET_SETTINGS.city;
const own = { ...AUTO_SWITCHER_PRESET_SETTINGS.move, low_bitrate_kbps: 900, fallback_after_s: 7, offline_grace_s: 7 };

function row(over: Partial<AutoSwitcherConfigRow> = {}): AutoSwitcherConfigRow {
  return {
    user_id: "u1",
    enabled: true,
    preset: "city",
    custom_settings: null,
    live_scenes: [{ uuid: "s-irl", name: "IRL" }],
    scene_model: "three",
    scene_degraded_uuid: "s-low",
    scene_degraded_name: "Low",
    scene_offline_uuid: "s-brb",
    scene_offline_name: "BRB",
    override_scene_uuid: null,
    override_scene_name: null,
    override_expires_at: null,
    ...over,
  } as AutoSwitcherConfigRow;
}

describe("userSwitcherView", () => {
  it("no row: setup none, the default place", () => {
    const v = userSwitcherView(null, NOW);
    expect(v.setup).toBe("none");
    expect(v.place).toBe("move");
    expect(v.frozen_s).toBe(AUTO_SWITCHER_PRESET_SETTINGS.move.fallback_after_s);
    expect(v.scenes).toEqual({ live: [], low: null, offline: null });
    expect(v.hold).toBeNull();
  });

  it("a plain place: its number, no own card, the four places with their numbers", () => {
    const v = userSwitcherView(row(), NOW);
    expect(v).toMatchObject({ setup: "on", place: "city", own_values: false, own_frozen_s: null, frozen_s: 3, place_frozen_s: null });
    expect(v.places.map((p) => [p.id, p.title, p.frozen_s])).toEqual([
      ["fixed", "Fixed spot", 3],
      ["city", "City", 3],
      ["move", "On the move", 4],
      ["remote", "Remote", 6],
    ]);
    expect(v.places[1]!.blurb).toBe("Walking in town");
    expect(v.scenes.low).toEqual({ uuid: "s-low", name: "Low" });
    expect(v).toMatchObject({ frozen_min_s: 1, frozen_max_s: 60, short_dip_switches_below_s: 3 });
  });

  it("a place with a changed frozen time says the place's own number", () => {
    const v = userSwitcherView(row({ preset: "custom", custom_settings: { ...city, fallback_after_s: 5, offline_grace_s: 5 } }), NOW);
    expect(v).toMatchObject({ place: "city", frozen_s: 5, place_frozen_s: 3, own_values: false });
  });

  it("own values: place own, and the own card stays on a place", () => {
    expect(userSwitcherView(row({ preset: "custom", custom_settings: own }), NOW)).toMatchObject({
      place: "own",
      own_values: true,
      own_frozen_s: 7,
      frozen_s: 7,
      place_frozen_s: null,
    });
    expect(userSwitcherView(row({ preset: "remote", custom_settings: own }), NOW)).toMatchObject({
      place: "remote",
      own_values: true,
      own_frozen_s: 7,
      frozen_s: 6,
    });
  });

  it("off, the 2-scene model and an expired hold", () => {
    const v = userSwitcherView(
      row({ enabled: false, scene_model: "two", override_scene_uuid: "s-x", override_expires_at: "2026-12-16T11:59:00Z" }),
      NOW,
    );
    expect(v.setup).toBe("off");
    expect(v.scenes.low).toBeNull();
    expect(v.hold).toBeNull();
    const held = userSwitcherView(row({ override_scene_uuid: "s-x", override_scene_name: "Cam", override_expires_at: null }), NOW);
    expect(held.hold).toEqual({ scene_uuid: "s-x", scene_name: "Cam", expires_at: null });
  });
});

describe("applyPresetChange", () => {
  it("a place keeps the stored custom values", () => {
    expect(applyPresetChange(row({ preset: "custom", custom_settings: own }), { place: "fixed" })).toEqual({
      preset: "fixed",
      custom_settings: own,
    });
  });

  it("own needs own values", () => {
    expect(applyPresetChange(row(), { place: "own" })).toBeNull();
    expect(applyPresetChange(row({ preset: "city", custom_settings: own }), { place: "own" })).toEqual({
      preset: "custom",
      custom_settings: own,
    });
  });

  it("the frozen time: custom over the place, back to the plain place at its own number", () => {
    const changed = applyPresetChange(row(), { frozen_s: 8 });
    expect(changed).toEqual({ preset: "custom", custom_settings: { ...city, fallback_after_s: 8, offline_grace_s: 8 } });
    const back = applyPresetChange(row({ preset: "custom", custom_settings: changed!.custom_settings }), { frozen_s: 3 });
    expect(back).toEqual({ preset: "city", custom_settings: null });
  });
});
