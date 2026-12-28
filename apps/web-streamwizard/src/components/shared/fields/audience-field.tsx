"use client";

import type { Audience } from "@repo/workflows/audience/schema";
import { AudiencePeople } from "./audience-people";
import { AudienceRoles, EveryoneSelect } from "./audience-roles";
import { readAudience } from "./audience-value";
import { SharedChatSwitch } from "./shared-chat-switch";

type AudienceFieldProps = { id: string; value: unknown; onUpdate(change: (now: Audience) => Audience): void };

/** "Who can use this?" with all its parts in one place. The command window has the same parts, spread over its rows. */
export function AudienceField({ id, value, onUpdate }: AudienceFieldProps) {
  const audience = readAudience(value);
  const everyone = audience.roles.includes("everyone");
  return (
    <div className="space-y-4">
      <EveryoneSelect id={id} label="Who can use this?" everyone={everyone} onChange={(on) => onUpdate((now) => ({ ...now, roles: on ? ["everyone"] : [] }))} />
      {!everyone && <AudienceRoles audience={audience} onUpdate={onUpdate} />}
      <AudiencePeople audience={audience} onUpdate={onUpdate} />
      <SharedChatSwitch audience={audience} onUpdate={onUpdate} />
    </div>
  );
}
