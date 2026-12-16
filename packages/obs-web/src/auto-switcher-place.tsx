"use client";

import { useId } from "react";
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
import { Building2, MapPin, SlidersHorizontal, TrainFront, Trees } from "lucide-react";
import { cn } from "@repo/ui";
import { FROZEN_LINE_S, SHORT_DIP_S, frozenMarkerPercent } from "./auto-switcher-view";
import { ChoiceCards, StepperRow } from "./setting-row";

// "Where are you streaming?" and the frozen time (§17.6), shared by the
// dashboard form and the phone deck. Which place is selected is derived from
// the values (placeOf), never stored.

export interface PresetValue {
  preset: AutoSwitcherPreset;
  custom_settings: AutoSwitcherSettings | null;
}

const PLACE_ICONS = { fixed: MapPin, city: Building2, move: TrainFront, remote: Trees };
const PLACE_OPTIONS = AUTO_SWITCHER_PLACE_PRESETS.map((p) => ({
  value: p as string,
  ...AUTO_SWITCHER_PLACE_COPY[p],
  icon: PLACE_ICONS[p],
}));
const OWN = "own";
const OWN_OPTION = {
  value: OWN,
  title: "Your own values",
  blurb: "Set by you under All values",
  icon: SlidersHorizontal,
};

/** The place cards. `compact` (the deck): two in a row with the icon left of the text. */
export function PlaceCards({
  value,
  disabled,
  compact,
  onChange,
}: {
  value: PresetValue;
  disabled?: boolean;
  compact?: boolean;
  onChange: (next: PresetValue) => void;
}) {
  const { preset, custom_settings } = value;
  const place = placeOf(preset, custom_settings);
  const onOwn = preset === "custom" && place === null;
  // Own values stay one click away while they are stored, also on a place.
  const options = onOwn || ownSettings(custom_settings) ? [...PLACE_OPTIONS, OWN_OPTION] : PLACE_OPTIONS;
  // Four in a row only when its own box is wide enough, not the screen.
  return (
    <div className="@container">
      <ChoiceCards
        label="Where are you streaming?"
        value={onOwn ? OWN : place}
        disabled={disabled}
        stacked={!compact}
        className={cn("grid grid-cols-2 gap-2 space-y-0", compact ? "p-3" : "p-0 @2xl:grid-cols-4")}
        options={options}
        onChange={(next) =>
          onChange(
            next === OWN
              ? { preset: "custom", custom_settings }
              : { preset: next as AutoSwitcherPlacePreset, custom_settings },
          )
        }
      />
    </div>
  );
}

/** The frozen-time stepper, the line under it and what it means. */
export function FrozenTime({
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
  const frozen = currentSettings(preset, custom_settings).fallback_after_s;
  const changed =
    preset === "custom" && place
      ? ` Changed by you. ${AUTO_SWITCHER_PLACE_COPY[place].title} uses ${AUTO_SWITCHER_PRESET_SETTINGS[place].fallback_after_s} s.`
      : "";
  // An id for the stripe pattern, without the characters url(#...) cannot take.
  const patternId = `dip${useId().replace(/[^a-zA-Z0-9_-]/g, "")}`;
  return (
    <div>
      <StepperRow
        large
        label="Switch scene when the picture is frozen for"
        unit="seconds"
        showUnit
        value={frozen}
        min={1}
        max={60}
        disabled={disabled}
        onChange={(seconds) => onChange(applyFrozenTime(preset, custom_settings, seconds))}
      />
      <div className="space-y-2 px-4 pb-4">
        {/* Decoration for sighted users; the sentence below carries the meaning. */}
        <div aria-hidden>
          <div className="relative h-6 overflow-hidden rounded-md bg-muted">
            <svg
              className="absolute inset-y-0 left-0 h-full text-muted-foreground"
              style={{ width: `${(SHORT_DIP_S / FROZEN_LINE_S) * 100}%` }}
            >
              <defs>
                <pattern
                  id={patternId}
                  width="6"
                  height="6"
                  patternUnits="userSpaceOnUse"
                  patternTransform="rotate(45)"
                >
                  <rect width="2" height="6" fill="currentColor" />
                </pattern>
              </defs>
              <rect width="100%" height="100%" fill={`url(#${patternId})`} />
            </svg>
            <div
              className="absolute inset-0 transition-transform duration-200 ease-out motion-reduce:transition-none"
              style={{ transform: `translateX(${frozenMarkerPercent(frozen)}%)` }}
            >
              <div className="h-full w-[3px] -translate-x-full bg-foreground" />
            </div>
          </div>
          <div className="mt-1 flex justify-between gap-2 text-xs text-muted-foreground">
            <span>Striped: a short dip, about 2 s</span>
            <span>{FROZEN_LINE_S} s</span>
          </div>
        </div>
        <p className="text-sm text-muted-foreground">
          {frozen < 3 ? "A short dip also switches your scene." : "A short dip stays on your picture."}
          {changed}
        </p>
      </div>
    </div>
  );
}
