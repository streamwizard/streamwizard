"use client";

import { NativeSelect, NativeSelectOption } from "@repo/ui";

type YesNoSelectProps = {
  label: string;
  /** "true" or "false", as the page passes every value as text. */
  value: string;
  disabled: boolean;
  onChange(value: string): void;
};

/** A saved Yes or No, picked instead of typed. */
export function YesNoSelect({ label, value, disabled, onChange }: YesNoSelectProps) {
  return (
    <NativeSelect className="min-w-24 flex-1" value={value} disabled={disabled} aria-label={label} onChange={(e) => onChange(e.target.value)}>
      <NativeSelectOption value="true">Yes</NativeSelectOption>
      <NativeSelectOption value="false">No</NativeSelectOption>
    </NativeSelect>
  );
}
