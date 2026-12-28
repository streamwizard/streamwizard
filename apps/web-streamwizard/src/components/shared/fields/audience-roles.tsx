"use client";

import { AUDIENCE_ROLE_LABELS, AUDIENCE_ROLES } from "@repo/workflows/audience/schema";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@repo/ui";
import { cn } from "@/lib/utils";
import { AudienceDetails } from "./audience-details";
import type { AudiencePartProps } from "./audience-people";
import { toggleRole } from "./audience-value";
import { RoleChips } from "./role-chips";

type EveryoneSelectProps = {
  id?: string;
  label: string;
  everyone: boolean;
  onChange(everyone: boolean): void;
  className?: string;
};

/** The first question of "Who can use this?". Which people comes after it, only when it isn't everyone. */
export function EveryoneSelect({ id, label, everyone, onChange, className }: EveryoneSelectProps) {
  return (
    <Select value={everyone ? "everyone" : "some"} onValueChange={(next) => onChange(next === "everyone")}>
      <SelectTrigger id={id} aria-label={label} className={cn("w-full data-[size=default]:h-11 md:data-[size=default]:h-9", className)}>
        <SelectValue />
      </SelectTrigger>
      <SelectContent>
        <SelectItem value="everyone">Everyone</SelectItem>
        <SelectItem value="some">Only some people</SelectItem>
      </SelectContent>
    </Select>
  );
}

type AudienceRolesProps = AudiencePartProps & {
  /** The streamer is always allowed, so there is nothing to pick about them. */
  streamerAlways?: boolean;
};

/** Which people on Twitch. Offers every role the check knows, so no screen can miss one. */
export function AudienceRoles({ audience, streamerAlways = false, onUpdate }: AudienceRolesProps) {
  const roles = AUDIENCE_ROLES.filter((role) => role !== "everyone" && !(streamerAlways && role === "broadcaster"));
  return (
    <>
      <RoleChips
        label="Who can use it on Twitch"
        options={roles.map((value) => ({ value, label: AUDIENCE_ROLE_LABELS[value] }))}
        picked={audience.roles}
        onToggle={(role, on) => onUpdate((now) => ({ ...now, roles: toggleRole(now.roles, role, on) }))}
      />
      <AudienceDetails roles={audience.roles} value={audience} onChange={(patch) => onUpdate((now) => ({ ...now, ...patch }))} />
    </>
  );
}
