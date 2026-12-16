"use client";

import {
  AUTO_SWITCHER_PLACE_COPY,
  AUTO_SWITCHER_PLACE_PRESETS,
  AUTO_SWITCHER_PRESET_SETTINGS,
  type AutoSwitcherPlacePreset,
  type AutoSwitcherPreset,
} from "@repo/schemas/auto-switcher/constants";
import {
  applyFrozenTime,
  currentSettings,
  ownSettings,
  placeOf,
  type AutoSwitcherSettings,
} from "@repo/schemas/auto-switcher/settings";
import { Info } from "lucide-react";
import { ChoiceCards, StepperRow } from "./setting-row";

// "Where are you streaming?" and the frozen time (§17.6), shared by the
// dashboard form and the phone deck. Which place is selected is derived from
// the values (placeOf), never stored.

export interface PresetValue {
  preset: AutoSwitcherPreset;
  custom_settings: AutoSwitcherSettings | null;
}

const PLACE_OPTIONS: { value: string; title: string; blurb: string }[] = AUTO_SWITCHER_PLACE_PRESETS.map((p) => ({
  value: p,
  ...AUTO_SWITCHER_PLACE_COPY[p],
}));
const OWN = "own";
const OWN_OPTION = { value: OWN, title: "Your own values", blurb: "Set by you under All values" };

/** Place cards, the note under them and the frozen-time stepper: rows for a SettingSection. */
export function PlaceSettings({
  value,
  disabled,
  onChange,
}: {
  value: PresetValue;
  disabled?: boolean;
  onChange: (next: PresetValue) => void;
}) {
  const { preset, custom_settings } = value;
  const place = placeOf(preset, custom_settings);
  const onOwn = preset === "custom" && place === null;
  // Own values stay one click away while they are stored, also on a place.
  const options = onOwn || ownSettings(custom_settings) ? [...PLACE_OPTIONS, OWN_OPTION] : PLACE_OPTIONS;
  const frozen = currentSettings(preset, custom_settings).fallback_after_s;
  return (
    <>
      <div>
        <ChoiceCards
          label="Where are you streaming?"
          value={onOwn ? OWN : place}
          disabled={disabled}
          className="grid gap-2 space-y-0 sm:grid-cols-2"
          options={options}
          onChange={(next) =>
            onChange(
              next === OWN
                ? { preset: "custom", custom_settings }
                : { preset: next as AutoSwitcherPlacePreset, custom_settings },
            )
          }
        />
        {preset === "custom" && place ? (
          <p className="px-4 pb-3 text-xs text-muted-foreground">
            {`Changed by you. ${AUTO_SWITCHER_PLACE_COPY[place].title} uses ${AUTO_SWITCHER_PRESET_SETTINGS[place].fallback_after_s} s.`}
          </p>
        ) : null}
      </div>
      <div>
        <StepperRow
          label="Switch scene when the picture is frozen for"
          unit="seconds"
          showUnit
          value={frozen}
          min={1}
          max={60}
          disabled={disabled}
          onChange={(seconds) => onChange(applyFrozenTime(preset, custom_settings, seconds))}
        />
        {frozen < 3 ? (
          <p className="flex gap-2 px-4 pb-3 text-xs text-muted-foreground">
            <Info className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden />A short dip can freeze the picture for about 2
            seconds. This low, OBS switches for that too.
          </p>
        ) : null}
      </div>
    </>
  );
}

const ALL_SETTINGS: {
  key: keyof AutoSwitcherSettings;
  label: string;
  help: string;
  unit: string;
  min: number;
  max: number;
  step?: number;
  offAt?: number;
}[] = [
  {
    key: "fallback_after_s",
    label: "Bad connection before a switch",
    help: "Seconds of bad connection before OBS switches away. 1 to 60.",
    unit: "seconds",
    min: 1,
    max: 60,
  },
  {
    key: "offline_grace_s",
    label: "Extra wait when the picture is gone",
    help: "Seconds to wait before the connection-lost scene. 0 to 60.",
    unit: "seconds",
    min: 0,
    max: 60,
  },
  {
    key: "recover_after_s",
    label: "Good connection before going back",
    help: "Seconds of good connection before the live scene comes back. 2 to 300.",
    unit: "seconds",
    min: 2,
    max: 300,
  },
  {
    key: "startup_after_s",
    label: "Good connection at the start",
    help: "Seconds of good connection before a new stream goes to the live scene. 1 to 120.",
    unit: "seconds",
    min: 1,
    max: 120,
  },
  {
    key: "min_scene_time_s",
    label: "Shortest time on a scene",
    help: "Only slows a switch to a better scene. 0 to 120.",
    unit: "seconds",
    min: 0,
    max: 120,
  },
  {
    key: "flap_backoff_max",
    label: "Longer wait when it keeps dropping",
    help: "A drop soon after going back doubles the wait, up to this many times. 1 to 8, 1 is off.",
    unit: "times",
    min: 1,
    max: 8,
    offAt: 1,
  },
  {
    key: "min_fps",
    label: "Lowest frame rate",
    help: "Below this the connection counts as bad. 0 to 60, 0 is off.",
    unit: "fps",
    min: 0,
    max: 60,
    offAt: 0,
  },
  {
    key: "low_bitrate_kbps",
    label: "Lowest bitrate",
    help: "Below this the connection counts as bad, when the frame rate is not known. 0 to 20000, 0 is off.",
    unit: "kbit/s",
    min: 0,
    max: 20000,
    step: 50,
    offAt: 0,
  },
  {
    key: "max_drop_pct",
    label: "Most lost packets",
    help: "Above this the connection counts as bad. 0 to 50, 0 is off.",
    unit: "%",
    min: 0,
    max: 50,
    step: 0.5,
    offAt: 0,
  },
  {
    key: "rtt_limit_ms",
    label: "Highest ping",
    help: "Above this the connection counts as bad. 0 is off, else 50 to 10000.",
    unit: "ms",
    min: 0,
    max: 10000,
    step: 50,
    offAt: 0,
  },
];

/** Every setting on its own row. A change makes the values custom. */
export function AllSettingsRows({
  value,
  disabled,
  errors,
  onChange,
}: {
  value: PresetValue;
  disabled?: boolean;
  errors?: Partial<Record<keyof AutoSwitcherSettings, { message?: string }>>;
  onChange: (next: PresetValue) => void;
}) {
  const current = currentSettings(value.preset, value.custom_settings);
  return (
    <>
      {ALL_SETTINGS.map((s) => (
        <StepperRow
          key={s.key}
          label={s.label}
          description={s.help}
          unit={s.unit}
          showUnit
          offAt={s.offAt}
          value={current[s.key]}
          min={s.min}
          max={s.max}
          step={s.step}
          disabled={disabled}
          error={errors?.[s.key]?.message}
          onChange={(next) => onChange({ preset: "custom", custom_settings: { ...current, [s.key]: next } })}
        />
      ))}
    </>
  );
}
