import type { TwitchScope } from "@repo/schemas/twitch-scopes";
import type { AudienceRole } from "./schema";

/**
 * What the streamer has to allow at Twitch before we can look up who has a
 * role. Any one of them is enough, the first is the one to ask for. A role
 * that isn't here needs nothing more than what every sign-in gives.
 */
export const ROLE_SCOPES = {
  vip: ["channel:read:vips", "channel:manage:vips"],
  moderator: ["moderation:read", "channel:manage:moderators"],
  editor: ["channel:read:editors"],
} as const satisfies Partial<Record<AudienceRole, readonly TwitchScope[]>>;

type LookedUpRole = keyof typeof ROLE_SCOPES;

/** Roles we have to look up, where there is no badge to see: in Discord. In chat only an editor has none. */
export const LOOKED_UP_ROLES = { discord: ["vip", "moderator", "editor"], chat: ["editor"] } as const satisfies Record<string, readonly LookedUpRole[]>;

/** Which of these roles we can't see yet. `granted` null: we don't know what they allowed, so at least not these. */
export function unseenRoles(roles: readonly AudienceRole[], place: keyof typeof LOOKED_UP_ROLES, granted: readonly string[] | null | undefined): LookedUpRole[] {
  return LOOKED_UP_ROLES[place].filter((role) => roles.includes(role) && !ROLE_SCOPES[role].some((scope) => granted?.includes(scope)));
}
