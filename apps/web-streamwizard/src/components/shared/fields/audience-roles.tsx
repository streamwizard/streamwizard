"use client";

import { AUDIENCE_ROLES } from "@repo/workflows/audience/schema";
import { AudienceDetails } from "./audience-details";
import type { AudiencePartProps } from "./audience-people";
import { toggleRole } from "./audience-value";
import { RoleChips } from "./role-chips";

type AudienceRolesProps = AudiencePartProps & {
  /** The streamer is always allowed, so there is nothing to pick about them. */
  streamerAlways?: boolean;
};

/** Everyone, or which people on Twitch. Offers every role the check knows, so no screen can miss one. */
export function AudienceRoles({ audience, streamerAlways = false, onUpdate }: AudienceRolesProps) {
  return (
    <>
      <RoleChips
        label="Who can use it on Twitch"
        roles={AUDIENCE_ROLES.filter((role) => !(streamerAlways && role === "broadcaster"))}
        picked={audience.roles}
        onToggle={(role, on) => onUpdate((now) => ({ ...now, roles: toggleRole(now.roles, role, on) }))}
      />
      <AudienceDetails roles={audience.roles} value={audience} onChange={(patch) => onUpdate((now) => ({ ...now, ...patch }))} />
    </>
  );
}
