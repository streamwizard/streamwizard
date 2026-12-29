"use client";

import { Label, Switch } from "@repo/ui";

type BelowZeroSwitchProps = {
  id: string;
  checked: boolean;
  onChange(allowNegative: boolean): void;
};

/** "Can go below 0": off, a number stops at 0. */
export function BelowZeroSwitch({ id, checked, onChange }: BelowZeroSwitchProps) {
  return (
    <div className="flex items-center justify-between gap-4">
      <div className="space-y-0.5">
        <Label htmlFor={id}>Can go below 0</Label>
        <p className="text-muted-foreground text-sm">Off: it stops at 0.</p>
      </div>
      <Switch id={id} checked={checked} onCheckedChange={onChange} />
    </div>
  );
}
