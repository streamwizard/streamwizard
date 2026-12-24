"use client";

import { Check } from "lucide-react";
import { Toggle } from "@repo/ui/components/ui/toggle";

/** A toggle chip with its count (aria-pressed); a check when on, so the state never rests on colour. */
export function FilterChip({
  label,
  count,
  pressed,
  onPressedChange,
  icon,
}: {
  label: React.ReactNode;
  count?: number;
  pressed: boolean;
  onPressedChange: (pressed: boolean) => void;
  icon?: React.ReactNode;
}) {
  return (
    <Toggle variant="outline" size="sm" pressed={pressed} onPressedChange={onPressedChange} className="h-11 px-3 md:h-8">
      {pressed ? <Check aria-hidden /> : icon}
      {label}
      {count !== undefined && <span className="text-muted-foreground tabular-nums">{count}</span>}
    </Toggle>
  );
}

/** Adds or removes `value` from a set of chips that are on. */
export const toggled = <T,>(set: ReadonlySet<T>, value: T, on: boolean): Set<T> => {
  const next = new Set(set);
  if (on) next.add(value);
  else next.delete(value);
  return next;
};
