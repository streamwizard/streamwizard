"use client";

import type { Cooldown } from "@repo/workflows/audience/schema";
import { Label } from "@repo/ui";
import { useId } from "react";
import { OptionPicker } from "@/components/shared/fields/option-picker";
import { secondsText } from "@/lib/commands/describe";

const TIMES = [0, 5, 10, 30, 60, 300];

const ROWS = [
  { key: "globalSeconds", label: "Everyone" },
  { key: "userSeconds", label: "Per viewer" },
] as const satisfies readonly { key: keyof Cooldown; label: string }[];

type CommandCooldownProps = {
  value: Cooldown;
  onChange(value: Cooldown): void;
  /** For a time that isn't in the list. */
  onOther(): void;
};

/** How long before it works again, for everyone and for the same viewer. */
export function CommandCooldown({ value, onChange, onOther }: CommandCooldownProps) {
  const id = useId();
  return (
    <section className="space-y-3">
      <h3 className="text-sm font-medium">Cooldown</h3>
      {ROWS.map(({ key, label }) => (
        <div key={key} className="flex items-center gap-3">
          <Label htmlFor={`${id}-${key}`} className="w-20 shrink-0 font-normal">
            {label}
          </Label>
          <OptionPicker
            id={`${id}-${key}`}
            className="h-11 flex-1 md:h-9"
            value={String(value[key])}
            // One they typed themselves is in the list too.
            options={[...new Set([...TIMES, value[key]])].sort((a, b) => a - b).map((seconds) => ({ value: String(seconds), label: seconds === 0 ? "None" : secondsText(seconds) }))}
            onChange={(seconds) => onChange({ ...value, [key]: Number(seconds) })}
            action={{ label: "Another time", onSelect: onOther }}
          />
        </div>
      ))}
    </section>
  );
}
