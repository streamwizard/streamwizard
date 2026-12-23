"use client";

import { type Cooldown, CooldownSchema } from "@repo/workflows/audience/schema";
import { Input, Label } from "@repo/ui";

type CooldownFieldProps = {
  id: string;
  value: unknown;
  onChange(value: Cooldown): void;
};

function seconds(raw: string): number {
  return Math.min(86_400, Math.max(0, Math.trunc(Number(raw) || 0)));
}

/** Seconds before anyone, and before the same viewer, can start it again. */
export function CooldownField({ id, value, onChange }: CooldownFieldProps) {
  const parsed = CooldownSchema.safeParse(value ?? {});
  const cooldown = parsed.success ? parsed.data : CooldownSchema.parse({});

  return (
    <div className="grid grid-cols-2 gap-2">
      <div className="space-y-1">
        <Label htmlFor={`${id}-global`} className="text-xs">
          For everyone (seconds)
        </Label>
        <Input id={`${id}-global`} type="number" min={0} value={cooldown.globalSeconds} onChange={(e) => onChange({ ...cooldown, globalSeconds: seconds(e.target.value) })} />
      </div>
      <div className="space-y-1">
        <Label htmlFor={`${id}-user`} className="text-xs">
          Per viewer (seconds)
        </Label>
        <Input id={`${id}-user`} type="number" min={0} value={cooldown.userSeconds} onChange={(e) => onChange({ ...cooldown, userSeconds: seconds(e.target.value) })} />
      </div>
    </div>
  );
}
