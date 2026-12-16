import {
  AUTO_SWITCHER_PLACE_COPY,
  AUTO_SWITCHER_PLACE_PRESETS,
  AUTO_SWITCHER_PRESET_SETTINGS,
  type AutoSwitcherPlacePreset,
} from "@repo/schemas/auto-switcher/constants";
import { autoSwitcherPresetFormSchema, defaultsFrom, type AutoSwitcherPresetFormValues } from "@repo/schemas/auto-switcher/form";
import {
  applyFrozenTime,
  currentSettings,
  ownSettings,
  placeOf,
  type AutoSwitcherSceneRef,
} from "@repo/schemas/auto-switcher/settings";
import type { AutoSwitcherConfigRow } from "@repo/supabase/queries/irl/auto-switcher";
import { toSwitcherConfig } from "@/modules/auto-switcher/configs";

// What the phone app's Switcher tab and live status line draw (SWIRL-491),
// worked out here so the app holds no copy of the numbers or the rules. The
// place and frozen-time rules are the web's (packages/schemas settings.ts,
// the deck's PlaceCards and FrozenTime).

/** The frozen-time stepper's range, as the web's FrozenTime. */
export const FROZEN_MIN_S = 1;
export const FROZEN_MAX_S = 60;
/** Below this the page says a short dip also switches (FrozenTime in packages/obs-web: `frozen < 3`). */
export const SHORT_DIP_SWITCHES_BELOW_S = 3;

export type UserSwitcherPlace = AutoSwitcherPlacePreset | "own";

export interface UserSwitcherView {
  /** none: no config row yet; off: the switcher is turned off; on: it runs. */
  setup: "none" | "off" | "on";
  /** The place the values belong to, or "own" for the user's own values. */
  place: UserSwitcherPlace;
  /** The "own values" card shows (own values are stored, or picked). */
  own_values: boolean;
  /** The own values' frozen time, when they exist. */
  own_frozen_s: number | null;
  frozen_s: number;
  /** The place's own frozen time when frozen_s differs from it ("Changed by you. City uses 3 s."), else null. */
  place_frozen_s: number | null;
  frozen_min_s: number;
  frozen_max_s: number;
  short_dip_switches_below_s: number;
  places: { id: AutoSwitcherPlacePreset; title: string; blurb: string; frozen_s: number }[];
  scenes: { live: AutoSwitcherSceneRef[]; low: AutoSwitcherSceneRef | null; offline: AutoSwitcherSceneRef | null };
  /** A hold that has not expired. */
  hold: { scene_uuid: string; scene_name: string | null; expires_at: string | null } | null;
}

const PLACES = AUTO_SWITCHER_PLACE_PRESETS.map((id) => ({
  id,
  ...AUTO_SWITCHER_PLACE_COPY[id],
  frozen_s: AUTO_SWITCHER_PRESET_SETTINGS[id].fallback_after_s,
}));

/** The place and custom values as the deck's form loads them. */
function presetOf(row: AutoSwitcherConfigRow | null): AutoSwitcherPresetFormValues {
  const { preset, custom_settings } = defaultsFrom(row);
  return { preset, custom_settings };
}

export function userSwitcherView(row: AutoSwitcherConfigRow | null, now: number): UserSwitcherView {
  const { preset, custom_settings } = presetOf(row);
  const place = placeOf(preset, custom_settings);
  const own = ownSettings(custom_settings);
  const frozen = currentSettings(preset, custom_settings).fallback_after_s;
  const placeFrozen = place ? AUTO_SWITCHER_PRESET_SETTINGS[place].fallback_after_s : null;
  const config = row ? toSwitcherConfig(row) : null;
  const hold = config?.hold && (!config.hold.expires_at || Date.parse(config.hold.expires_at) > now) ? config.hold : null;
  return {
    setup: !row ? "none" : row.enabled ? "on" : "off",
    place: place ?? "own",
    own_values: place === null || own !== null,
    own_frozen_s: place === null ? frozen : (own?.fallback_after_s ?? null),
    frozen_s: frozen,
    place_frozen_s: placeFrozen !== null && placeFrozen !== frozen ? placeFrozen : null,
    frozen_min_s: FROZEN_MIN_S,
    frozen_max_s: FROZEN_MAX_S,
    short_dip_switches_below_s: SHORT_DIP_SWITCHES_BELOW_S,
    places: PLACES,
    scenes: {
      live: config?.live_scenes ?? [],
      low: config?.low_scene ?? null,
      offline: config?.offline_scene ?? null,
    },
    hold,
  };
}

export type PresetChange = { place: UserSwitcherPlace } | { frozen_s: number };

/**
 * The preset and custom values after a tap, by the web's rules: a place keeps
 * the stored custom values (§17.6), "own" needs own values, the frozen time goes
 * through applyFrozenTime. null when "own" has nothing to go to.
 */
export function applyPresetChange(row: AutoSwitcherConfigRow, change: PresetChange): AutoSwitcherPresetFormValues | null {
  const { preset, custom_settings } = presetOf(row);
  let next: AutoSwitcherPresetFormValues;
  if ("frozen_s" in change) {
    next = applyFrozenTime(preset, custom_settings, change.frozen_s);
  } else if (change.place === "own") {
    const onOwn = preset === "custom" && placeOf(preset, custom_settings) === null;
    if (!onOwn && !ownSettings(custom_settings)) return null;
    next = { preset: "custom", custom_settings };
  } else {
    next = { preset: change.place, custom_settings };
  }
  const parsed = autoSwitcherPresetFormSchema.safeParse(next);
  return parsed.success ? parsed.data : null;
}
