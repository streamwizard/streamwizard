"use client";

import { currentSettings, type AutoSwitcherSettings } from "@repo/schemas/auto-switcher/settings";
import type { PresetValue } from "./auto-switcher-place";
import { StepperRow } from "./setting-row";

// "All values": every setting with a plain label, one line of explanation,
// its unit and range. Here fallback_after_s and offline_grace_s are separate.

export const ALL_SETTINGS: {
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

const BAD_KEYS: (keyof AutoSwitcherSettings)[] = ["min_fps", "low_bitrate_kbps", "max_drop_pct", "rtt_limit_ms"];
const GROUPS = [
  { title: "When it switches", settings: ALL_SETTINGS.filter((s) => !BAD_KEYS.includes(s.key)) },
  { title: "What counts as bad", settings: ALL_SETTINGS.filter((s) => BAD_KEYS.includes(s.key)) },
];

/** Every setting on its own row, in two groups. A change makes the values custom. */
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
      {GROUPS.map((group) => (
        <div key={group.title}>
          <h3 className="px-4 pt-4 pb-1 text-sm font-medium text-muted-foreground">{group.title}</h3>
          <div className="divide-y divide-border">
            {group.settings.map((s) => (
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
          </div>
        </div>
      ))}
    </>
  );
}
