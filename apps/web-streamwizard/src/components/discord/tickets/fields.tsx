"use client";

import { Input, NativeSelect, NativeSelectOption } from "@repo/ui";

interface ChoiceSelectProps<Value extends string | number | null> {
  id: string;
  value: Value;
  choices: readonly { value: Value; label: string }[];
  disabled: boolean;
  onChange(value: Value): void;
}

/** A short list of fixed choices. */
export function ChoiceSelect<Value extends string | number | null>({ id, value, choices, disabled, onChange }: ChoiceSelectProps<Value>) {
  return (
    <NativeSelect
      id={id}
      className="h-11 md:h-9"
      value={String(value)}
      disabled={disabled}
      onChange={(event) => {
        const picked = choices.find((choice) => String(choice.value) === event.target.value);
        if (picked) onChange(picked.value);
      }}
    >
      {choices.map((choice) => (
        <NativeSelectOption key={String(choice.value)} value={String(choice.value)}>
          {choice.label}
        </NativeSelectOption>
      ))}
    </NativeSelect>
  );
}

interface LimitInputProps {
  id: string;
  /** As it is typed. Empty: no limit. */
  value: string;
  max: number;
  disabled: boolean;
  onChange(value: string): void;
}

export function LimitInput({ id, value, max, disabled, onChange }: LimitInputProps) {
  return (
    <Input
      id={id}
      type="number"
      inputMode="numeric"
      min={1}
      max={max}
      placeholder="No limit"
      className="h-11 w-28 md:h-9"
      value={value}
      disabled={disabled}
      onChange={(event) => onChange(event.target.value)}
    />
  );
}
