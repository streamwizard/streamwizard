"use client";

import { AUDIENCE_LIMITS, type Audience } from "@repo/workflows/audience/schema";
import { Input, Label } from "@repo/ui";
import type { AudiencePartProps } from "./audience-people";
import { wholeUpTo } from "./audience-value";
import { OptionPicker } from "./option-picker";

const SUB_TIERS = [
  { value: "1", label: "Any tier" },
  { value: "2", label: "Tier 2 and up" },
  { value: "3", label: "Tier 3" },
];

/** How long somebody has to follow or be subscribed. Only for the roles that are picked. */
export function AudienceDetails({ audience, onUpdate }: AudiencePartProps) {
  const update = (patch: Partial<Audience>) => onUpdate((now) => ({ ...now, ...patch }));
  return (
    <>
      {audience.roles.includes("subscriber") && (
        <div className="grid grid-cols-2 gap-2">
          <div className="space-y-1">
            <Label className="text-xs">From tier</Label>
            <OptionPicker
              value={audience.minSubTier}
              options={SUB_TIERS}
              onChange={(tier) => update({ minSubTier: tier as Audience["minSubTier"] })}
            />
          </div>
          <div className="space-y-1">
            <Label className="text-xs">Subscribed at least (months)</Label>
            <Input
              type="number"
              min={0}
              max={AUDIENCE_LIMITS.subMonths}
              value={audience.minSubMonths}
              onChange={(e) => update({ minSubMonths: wholeUpTo(e.target.value, AUDIENCE_LIMITS.subMonths) })}
            />
          </div>
        </div>
      )}

      {audience.roles.includes("follower") && (
        <div className="space-y-1">
          <Label className="text-xs">Following at least (days)</Label>
          <Input
            type="number"
            min={0}
            max={AUDIENCE_LIMITS.followDays}
            value={audience.minFollowDays}
            onChange={(e) => update({ minFollowDays: wholeUpTo(e.target.value, AUDIENCE_LIMITS.followDays) })}
          />
        </div>
      )}
    </>
  );
}
