"use client";

import { currentSettings, type AutoSwitcherSettings } from "@repo/schemas/auto-switcher/settings";
import { ALL_SETTINGS } from "./auto-switcher-settings-list";
import type { PresetValue } from "./auto-switcher-place";
import { StepperRow } from "./setting-row";

// "All values" rows; the list itself is in ./auto-switcher-settings-list.

const BAD_KEYS: (keyof AutoSwitcherSettings)[] = ["low_bitrate_kbps", "max_drop_pct", "rtt_limit_ms"];
const GROUPS = [
  { title: "When it switches", settings: ALL_SETTINGS.filter((s) => !BAD_KEYS.includes(s.key)) },
  { title: "What counts as bad", settings: ALL_SETTINGS.filter((s) => BAD_KEYS.includes(s.key)) },
];

/** Every setting in the list on its own row, in two groups. A change makes the values custom. */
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
