import { describe, expect, test } from "bun:test";
import { AUTO_SWITCHER_PRESET_SETTINGS } from "./constants";
import { autoSwitcherPresetFormSchema, presetDefaultsFrom } from "./form";

const own = { ...AUTO_SWITCHER_PRESET_SETTINGS.city, offline_grace_s: 9 };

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
