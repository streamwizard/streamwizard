import { DiscordGuildsClient } from "../guilds/guilds";
import { DiscordMembersClient } from "../guilds/members";
import type { DiscordChannel, DiscordRole } from "../guilds/types";
import { discordBotToken } from "../env";
import { discordRequest } from "../lib/request";
import { canViewChannel } from "./channel-view";
import { roleManager, type RoleManager } from "./role-rules";

/** Everything about a server that whyRoleNotAllowed() asks for, except the reserved roles. */
export interface ServerRoles {
  roles: DiscordRole[];
  /** Null when the bot isn't in the server. */
  bot: RoleManager | null;
  /** The person asked for. Null when nobody was, or they aren't in the server. */
  actor: RoleManager | null;
  /**
   * Whether the bot sees this channel only because it is an administrator, while
   * the person asked for can't see it. The bot must not show it to them: nobody
   * gets more through the bot than they have themselves.
   */
  isHiddenFromActor(channel: DiscordChannel): boolean;
}

/** A bot's id never changes, so it is asked once per token. */
const botIds = new Map<string, string>();

async function botUserId(): Promise<string> {
  const token = discordBotToken();
  const known = botIds.get(token);
  if (known) return known;
  const { id } = await discordRequest<{ id: string }>("/users/@me", { failed: "Couldn't ask Discord who the bot is" });
  botIds.set(token, id);
  return id;
}

/**
 * Reads what decides whether the bot may hand out a role, for apps that have no
 * live connection to the server. Throws when one part couldn't be read: that is
 * "try later", never "not allowed".
 */
export async function readServerRoles({ guildId, actorUserId = null }: { guildId: string; actorUserId?: string | null }): Promise<ServerRoles> {
  const guilds = new DiscordGuildsClient({ guildId });
  const members = new DiscordMembersClient({ guildId });
  const botId = await botUserId();
  const [guild, roles, botRoleIds, actorRoleIds] = await Promise.all([
    guilds.getGuild(),
    guilds.listRoles(),
    members.getRoleIds(botId),
    actorUserId === null ? null : members.getRoleIds(actorUserId),
  ]);
  const manager = (userId: string, roleIds: string[] | null) => (roleIds ? roleManager({ userId, roleIds }, guild, roles) : null);
  const actorRules = { userId: actorUserId ?? "", roleIds: actorRoleIds ?? [] };
  const botRules = { userId: botId, roleIds: botRoleIds ?? [] };
  return {
    roles,
    bot: manager(botId, botRoleIds),
    actor: actorUserId === null ? null : manager(actorUserId, actorRoleIds),
    isHiddenFromActor: (channel) =>
      actorUserId !== null &&
      !canViewChannel(actorRules, channel, { guild, roles }) &&
      canViewChannel(botRules, channel, { guild, roles }) &&
      !canViewChannel(botRules, channel, { guild, roles, withoutAdministrator: true }),
  };
}
