"use client";

import { NativeSelect, NativeSelectOption } from "@repo/ui";

type YesNoSelectProps = {
  id?: string;
  /** For screen readers, when there is no label with this id. */
  label?: string;
  /** "true" or "false", as the page passes every value as text. */
  value: string;
  disabled?: boolean;
  onChange(value: string): void;
};

/** A saved Yes or No, picked instead of typed. */
export function YesNoSelect({ id, label, value, disabled, onChange }: YesNoSelectProps) {
  return (
    <NativeSelect id={id} className="h-11 min-w-24 md:h-9" value={value} disabled={disabled} aria-label={label} onChange={(e) => onChange(e.target.value)}>
      <NativeSelectOption value="true">Yes</NativeSelectOption>
      <NativeSelectOption value="false">No</NativeSelectOption>
    </NativeSelect>
  );
}
