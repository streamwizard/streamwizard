"use client";

import { AUDIENCE_LIMITS, type Audience, type AudienceRole } from "@repo/workflows/audience/schema";
import { Input, Label } from "@repo/ui";
import { useId } from "react";
import { wholeUpTo } from "./audience-value";
import { OptionPicker } from "./option-picker";

const SUB_TIERS = [
  { value: "1", label: "Any tier" },
  { value: "2", label: "Tier 2 and up" },
  { value: "3", label: "Tier 3" },
];

/** Without months where Twitch doesn't tell them: it only does in chat. */
type Details = Pick<Audience, "minSubTier" | "minFollowDays"> & Partial<Pick<Audience, "minSubMonths">>;

type NumberFieldProps = { label: string; value: number; max: number; onChange(value: number): void };

function NumberField({ label, value, max, onChange }: NumberFieldProps) {
  const id = useId();
  return (
    <div className="space-y-1.5">
      <Label htmlFor={id}>{label}</Label>
      <Input id={id} type="number" min={0} max={max} className="h-11 md:h-9" value={value} onChange={(e) => onChange(wholeUpTo(e.target.value, max))} />
    </div>
  );
}

type AudienceDetailsProps = { roles: readonly AudienceRole[]; value: Details; onChange(patch: Partial<Details>): void };

/** How long somebody has to follow or be subscribed. Only for the roles that are picked. */
export function AudienceDetails({ roles, value, onChange }: AudienceDetailsProps) {
  const id = useId();
  const [follower, subscriber] = [roles.includes("follower"), roles.includes("subscriber")];
  if (!follower && !subscriber) return null;
  return (
    <div className="grid grid-cols-[repeat(auto-fit,minmax(7.5rem,1fr))] items-end gap-3">
      {follower && (
        <NumberField label="Min. days following" value={value.minFollowDays} max={AUDIENCE_LIMITS.followDays} onChange={(minFollowDays) => onChange({ minFollowDays })} />
      )}
      {subscriber && (
        <div className="space-y-1.5">
          <Label htmlFor={id}>Sub tier</Label>
          <OptionPicker
            id={id}
            className="h-11 md:h-9"
            value={value.minSubTier}
            options={SUB_TIERS}
            onChange={(tier) => onChange({ minSubTier: tier as Audience["minSubTier"] })}
          />
        </div>
      )}
      {subscriber && value.minSubMonths !== undefined && (
        <NumberField label="Min. months subbed" value={value.minSubMonths} max={AUDIENCE_LIMITS.subMonths} onChange={(minSubMonths) => onChange({ minSubMonths })} />
      )}
    </div>
  );
}
