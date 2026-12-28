import type { CommandSettings } from "@repo/commands/schema";
import type { TwitchScopeFeature } from "@repo/schemas/twitch-scopes";
import { AUDIENCE_ROLES, type AudienceRole } from "@repo/workflows/audience/schema";
import { ROLE_SCOPES, unseenRoles } from "@repo/workflows/audience/scopes";
import { scopeSetsFor } from "@repo/workflows/catalog/scopes";

/** The Twitch permissions of the streamer, and whether the Discord bot is in their server. */
export type Allowed = { granted: readonly string[] | null; hasDiscord: boolean };

type Who = Pick<CommandSettings, "onTwitch" | "onDiscord" | "twitchWho" | "discordWho">;
export type UnseenRole = ReturnType<typeof unseenRoles>[number];

/** The picked roles Twitch doesn't tell us about yet, so the bot can't check them. */
export function unseenIn({ onTwitch, onDiscord, twitchWho, discordWho }: Who, { granted, hasDiscord }: Allowed): UnseenRole[] {
  const chat = onTwitch ? unseenRoles(twitchWho.roles, "chat", granted) : [];
  const discord = onDiscord && hasDiscord && !discordWho.everyone ? unseenRoles(discordWho.twitchRoles, "discord", granted) : [];
  return [...new Set([...chat, ...discord])];
}

const NAMES: Record<UnseenRole, string> = { vip: "VIPs", moderator: "moderators", editor: "editors" };

/** "moderators and editors" */
export function roleNames(roles: readonly UnseenRole[]): string {
  const names = AUDIENCE_ROLES.filter((role: AudienceRole): role is UnseenRole => (roles as readonly AudienceRole[]).includes(role)).map((role) => NAMES[role]);
  return names.length > 1 ? `${names.slice(0, -1).join(", ")} and ${names.at(-1)}` : (names[0] ?? "");
}

/** What to ask at Twitch, in one trip. */
export const permissionsFor = (roles: readonly UnseenRole[]): (TwitchScopeFeature | "base")[] => scopeSetsFor(roles.map((role) => ROLE_SCOPES[role][0]));
