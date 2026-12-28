"use client";

import { Label, Switch } from "@repo/ui";
import { useId } from "react";
import type { AudiencePartProps } from "./audience-people";

/** Whether somebody typing in another channel of a shared chat counts too. */
export function SharedChatSwitch({ audience, onUpdate }: AudiencePartProps) {
  const id = useId();
  return (
    <div className="flex min-h-11 items-center justify-between gap-3 md:min-h-9">
      <Label htmlFor={id} className="font-normal">
        Also for viewers from other channels in a shared chat
      </Label>
      <Switch id={id} checked={audience.allowSharedChat} onCheckedChange={(allowSharedChat) => onUpdate((now) => ({ ...now, allowSharedChat }))} />
    </div>
  );
}
