"use client";

import { Switch } from "@repo/ui";

type BelowZeroSwitchProps = {
  /** The value's name, for screen readers when several are on the page. */
  name?: string;
  checked: boolean;
  disabled?: boolean;
  onChange(allowNegative: boolean): void;
};

/** "Can go below 0": off, a number stops at 0. */
export function BelowZeroSwitch({ name, checked, disabled, onChange }: BelowZeroSwitchProps) {
  return (
    <label className="flex shrink-0 items-center gap-2 text-sm">
      <Switch checked={checked} disabled={disabled} aria-label={name ? `${name} can go below 0` : "Can go below 0"} onCheckedChange={onChange} />
      Can go below 0
    </label>
  );
}
