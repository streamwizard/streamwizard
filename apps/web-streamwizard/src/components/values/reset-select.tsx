"use client";

import { Label, NativeSelect, NativeSelectOption } from "@repo/ui";

export type ResetPolicy = "never" | "stream" | "daily";

/** What a row says about it. Never is what people expect, so that says nothing. */
export const RESET_TEXT: Record<ResetPolicy, string | null> = {
  never: null,
  stream: "Starts over each stream",
  daily: "Starts over each day",
};

const OPTIONS: readonly { value: ResetPolicy; label: string }[] = [
  { value: "never", label: "Never" },
  { value: "stream", label: "When a new stream starts" },
  { value: "daily", label: "Every day (midnight UTC)" },
];

type ResetSelectProps<P extends ResetPolicy> = { id: string; value: P; choices: readonly P[]; onChange(policy: P): void };

/** "When does it start over?" */
export function ResetSelect<P extends ResetPolicy>({ id, value, choices, onChange }: ResetSelectProps<P>) {
  return (
    <div className="space-y-1.5 [&_[data-slot=native-select-wrapper]]:w-full">
      <Label htmlFor={id}>When does it start over?</Label>
      <NativeSelect id={id} className="h-11 md:h-9" value={value} onChange={(e) => onChange(e.target.value as P)}>
        {OPTIONS.filter((option) => (choices as readonly ResetPolicy[]).includes(option.value)).map((option) => (
          <NativeSelectOption key={option.value} value={option.value}>
            {option.label}
          </NativeSelectOption>
        ))}
      </NativeSelect>
    </div>
  );
}
