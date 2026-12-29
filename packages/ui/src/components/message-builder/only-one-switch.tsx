"use client";

import type { ButtonsElement } from "@repo/discord-message";
import { Switch } from "../ui/switch";

interface OnlyOneSwitchProps {
  row: ButtonsElement;
  onChange: (patch: Pick<ButtonsElement, "onlyOne">) => void;
}

/** For a row with more than one button that gives a role: whether somebody can have only one of those. */
export function OnlyOneSwitch({ row, onChange }: OnlyOneSwitchProps) {
  if (row.buttons.filter(({ kind }) => kind === "role").length < 2) return null;
  return (
    <label className="flex min-h-11 cursor-pointer items-center justify-between gap-3 border-t pt-3 text-sm md:min-h-10">
      <span>
        Only one of these roles
        <span className="block text-muted-foreground">Pressing another button in this row takes the old role off.</span>
      </span>
      {/* Left out when off, as in a message from before this existed. */}
      <Switch checked={row.onlyOne ?? false} onCheckedChange={(on) => onChange({ onlyOne: on || undefined })} />
    </label>
  );
}
