import { DiscordApi, type DiscordMember, DiscordUnavailableError } from "@repo/discord-api";
import type { LinkedViewer } from "@repo/supabase/queries/discord/servers/viewers";
import { isSnowflake, snowflakeDate } from "@repo/schemas/ids";
import { memberValues } from "@repo/workflows/events/member-values";
import type { TemplateScope } from "@repo/workflows/variables/resolve";
import { stepPersonId, stepText } from "../twitch/text";
import type { StepContext } from "../types";
import type { DiscordServices } from "./services";

/**
 * Who a Discord step is about. From a Twitch account to a Discord one goes
 * only through `linkedViewer`, which knows nobody who isn't in one of the
 * streamer's own servers. Somebody like that reads the same as somebody who
 * never linked, and every sentence about them says both.
 */
export const NOT_LINKED = "They haven't connected Discord and Twitch, or they aren't in your Discord server.";

export type StepPerson = { discordUserId: string | null; twitchUserId: string | null };

type Picked = { personFrom: "discord" | "twitch"; memberId: string; userId: string };

/** A Discord account's id from a member field, or null when it isn't one. */
export function stepMemberId(template: string, scope: TemplateScope): string | null {
  const id = stepText(template, scope, false, 50);
  return isSnowflake(id) ? id : null;
}

/** Both accounts of the person, as far as this streamer may know them in that server. Null when the setting gave nobody. */
export async function pickedPerson(discord: Pick<DiscordServices, "linkedViewer">, { userId }: Pick<StepContext, "userId">, config: Picked, scope: TemplateScope, serverId: string): Promise<StepPerson | null> {
  const here = (viewer: LinkedViewer | null) => (viewer?.guildIds.includes(serverId) ? viewer : null);
  if (config.personFrom === "discord") {
    const discordUserId = stepMemberId(config.memberId, scope);
    if (!discordUserId) return null;
    return { discordUserId, twitchUserId: here(await discord.linkedViewer(userId, { discordUserId }))?.twitch_user_id ?? null };
  }
  const twitchUserId = stepPersonId(config.userId, scope);
  if (!twitchUserId) return null;
  return { twitchUserId, discordUserId: here(await discord.linkedViewer(userId, { twitchUserId }))?.discord_user_id ?? null };
}

/** Somebody in a server, or null when they aren't in it. */
export const memberOf = (serverId: string, discordUserId: string): Promise<DiscordMember | null> => new DiscordApi({ guildId: serverId }).guilds.getMember(discordUserId);

/** The name people see in that server. */
export const memberName = ({ nick, user }: DiscordMember): string => nick ?? user.global_name ?? user.username;

/** What an event from Discord says about its member, asked from Discord now. */
export async function memberFacts(serverId: string, member: DiscordMember) {
  // Without this an answer with half of it would read as somebody without roles.
  if (!Array.isArray(member.roles)) throw new DiscordUnavailableError("Discord member lookup failed: a member without roles", 200);
  const roles = await new DiscordApi({ guildId: serverId }).guilds.listRoles();
  const { user, joined_at, premium_since } = member;
  const { roles: held, daysInServer, accountDays, isBoosting } = memberValues({
    id: user.id,
    name: memberName(member),
    roles: roles.filter(({ id }) => id !== serverId && member.roles.includes(id)).map(({ id, name }) => ({ id, name })),
    ...(joined_at && { joinedAt: joined_at }),
    accountCreatedAt: snowflakeDate(user.id).toISOString(),
    ...(premium_since !== undefined && { isBoosting: premium_since !== null }),
  });
  return { roles: held, daysInServer, accountDays, isBoosting };
}
