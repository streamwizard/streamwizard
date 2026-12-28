"use client";

import { Toggle } from "@repo/ui";
import { Check } from "lucide-react";

type RoleChipsProps<T extends string> = {
  /** What is being picked, for a screen reader. */
  label: string;
  options: readonly { value: T; label: string }[];
  picked: readonly string[];
  onToggle(value: T, on: boolean): void;
};

/** Kinds of people to pick, any number of them. */
export function RoleChips<T extends string>({ label, options, picked, onToggle }: RoleChipsProps<T>) {
  return (
    <div role="group" aria-label={label} className="flex flex-wrap gap-2">
      {options.map(({ value, label }) => (
        <Toggle
          key={value}
          variant="outline"
          pressed={picked.includes(value)}
          onPressedChange={(on) => onToggle(value, on)}
          className="data-[state=on]:border-primary h-11 rounded-full px-4 md:h-8 md:px-3"
        >
          {picked.includes(value) && <Check aria-hidden />}
          {label}
        </Toggle>
      ))}
    </div>
  );
}
