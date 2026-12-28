"use client";

import { AUDIENCE_ROLE_LABELS, AUDIENCE_ROLES, type Audience, type AudienceRole } from "@repo/workflows/audience/schema";
import { Checkbox, Label, Switch } from "@repo/ui";
import { AudienceDetails } from "./audience-details";
import { AudiencePeople } from "./audience-people";
import { readAudience, toggleRole } from "./audience-value";

type AudienceFieldProps = { id: string; value: unknown; onUpdate(change: (now: Audience) => Audience): void };

/** "Who can use this?": roles, sub and follow age, and named viewers who are always or never allowed. */
export function AudienceField({ id, value, onUpdate }: AudienceFieldProps) {
  const audience = readAudience(value);
  const has = (role: AudienceRole) => audience.roles.includes(role);

  return (
    <div className="space-y-4">
      <div className="grid grid-cols-2 gap-2">
        {AUDIENCE_ROLES.map((role) => (
          <div key={role} className="flex items-center gap-2">
            <Checkbox id={`${id}-${role}`} checked={has(role)} onCheckedChange={(on) => onUpdate((now) => ({ ...now, roles: toggleRole(now.roles, role, on === true) }))} />
            <Label htmlFor={`${id}-${role}`} className="text-sm font-normal" data-record="true">
              {AUDIENCE_ROLE_LABELS[role]}
            </Label>
          </div>
        ))}
      </div>
      {!AUDIENCE_ROLES.some(has) && <p className="text-xs text-red-600">Nobody is ticked yet. Tick who can use this.</p>}
      <AudienceDetails audience={audience} onUpdate={onUpdate} />
      <AudiencePeople audience={audience} onUpdate={onUpdate} />
      <div className="flex items-center justify-between gap-2">
        <Label htmlFor={`${id}-shared`} className="text-sm font-normal">
          Also react to viewers from other channels in a shared chat
        </Label>
        <Switch
          id={`${id}-shared`}
          checked={audience.allowSharedChat}
          onCheckedChange={(allowSharedChat) => onUpdate((now) => ({ ...now, allowSharedChat }))}
        />
      </div>
    </div>
  );
}
