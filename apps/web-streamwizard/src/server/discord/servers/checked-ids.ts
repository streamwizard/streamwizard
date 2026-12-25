import "server-only";

import {
  DiscordApi,
  DiscordApiError,
  type DiscordChannel,
  DiscordForbiddenError,
  DiscordMemberNotFoundError,
  type DiscordRole,
  getDiscordChannelMemberPermissions,
} from "@repo/discord-api";
import type { AlertPing } from "@repo/discord-message/alerts";
import { DiscordPermission, hasPermission } from "@repo/discord-api/permissions";
import type { DiscordServer } from "@repo/supabase/queries/discord/servers/servers";
import { channelKind, type ChannelKind } from "@repo/ui/components/discord/channel-kind";
import { ActionError } from "@/lib/action-error";
import { BOT_PERMISSIONS } from "@/lib/discord/permissions";
import { POST_CHANNELS } from "@/lib/discord/picker-options";
import { env } from "@/lib/env";
import { ROLE_REFUSALS } from "@/lib/workflows/discord-choices";
import { lookAtServer, type ServerLists } from "@/server/workflows/discord-lists";

// Channels and roles that come from the browser, checked against Discord's own
// list of that server before they are saved. Each check gives what Discord has,
// or throws an ActionError with the sentence for the streamer.

type ServerRef = Pick<DiscordServer, "guild_id" | "user_id">;
type Answer<T> = { found: T } | { refused: string };

const NOT_CHECKED = "Discord didn't answer, so we couldn't check what you picked. Nothing is saved. Try again in a minute.";
const CHANNEL_GONE = "That channel was deleted, or the bot can't see it. Pick another one, or give the bot View Channels there.";
const ROLE_GONE = "That role was deleted in Discord. Pick another one.";

/** Discord didn't answer, so there is no yes and no no. The sentence is for a page that saves nothing then. */
export class DiscordSilentError extends ActionError {
  constructor() {
    super(NOT_CHECKED);
  }
}

/** Before a no, Discord is asked once more: they may have put it right there a moment ago. */
async function askServer<T>(server: ServerRef, read: (lists: ServerLists) => Answer<T>): Promise<T> {
  let refused = "";
  for (const again of [false, true]) {
    const look = await lookAtServer(server.user_id, server.guild_id, { again });
    if (look.status === "stopped") throw new ActionError(look.text);
    if (look.status === "not_answering") throw new DiscordSilentError();
    const answer = read(look.lists);
    if ("found" in answer) return answer.found;
    refused = answer.refused;
  }
  throw new ActionError(refused);
}

/** A channel or category of this server, of one of these kinds. */
export async function checkChannel(server: ServerRef, channelId: string, kinds: readonly ChannelKind[]): Promise<DiscordChannel> {
  return askServer(server, ({ channels }): Answer<DiscordChannel> => {
    const found = channels.find(({ id }) => id === channelId);
    if (!found) return { refused: CHANNEL_GONE };
    const kind = channelKind(found.type);
    return kind && kinds.includes(kind) ? { found } : { refused: `${found.name} is the wrong kind of channel for this. Pick another one.` };
  });
}

/** A role of this server, whether or not the bot may give it. For a role to give: checkRoleToGive(). */
export async function checkRole(server: ServerRef, roleId: string): Promise<DiscordRole> {
  return askServer(server, ({ roles }): Answer<DiscordRole> => {
    const found = roles.find(({ id }) => id === roleId);
    // @everyone has the server's own id.
    return found && roleId !== server.guild_id ? { found } : { refused: ROLE_GONE };
  });
}

/**
 * A role of this server that the bot may give and take. `forModerators` is only
 * for the rule that gives a role to the channel's Twitch moderators: that role
 * may moderate.
 */
export async function checkRoleToGive(
  server: ServerRef,
  roleId: string,
  { forModerators = false }: { forModerators?: boolean } = {},
): Promise<DiscordRole> {
  return askServer(server, ({ roles, whyNotGive }): Answer<DiscordRole> => {
    const found = roles.find(({ id }) => id === roleId);
    const refusal = whyNotGive(roleId, { forModerators });
    return found && !refusal ? { found } : { refused: `The bot can't give that role. ${ROLE_REFUSALS[refusal ?? "missing"]}` };
  });
}

/** What somebody may do in a channel, with the channel's own rules counted. "0" when the bot can't see it, or they aren't in the server. */
async function permissionsIn(channelId: string, discordUserId: string): Promise<string> {
  try {
    return await getDiscordChannelMemberPermissions(channelId, discordUserId);
  } catch (error) {
    if (error instanceof DiscordForbiddenError || error instanceof DiscordMemberNotFoundError) return "0";
    if (!(error instanceof DiscordApiError)) throw error;
    throw error.kind === "gone" ? new ActionError(CHANNEL_GONE) : new DiscordSilentError();
  }
}

/** Discord gives a bot the id of its app. */
const botPermissionsIn = (channelId: string) => permissionsIn(channelId, env.DISCORD_CLIENT_ID);

/** What the bot may do in the server as a whole, before the rules of a channel. Throws what Discord answered. */
export const botPermissionsInServer = (guildId: string): Promise<string> =>
  new DiscordApi({ guildId, botToken: env.DISCORD_BOT_TOKEN }).members.getPermissions(env.DISCORD_CLIENT_ID);

type PermissionName = keyof typeof BOT_PERMISSIONS;

/**
 * A text or announcement channel of this server where the bot can post.
 * `alsoNeeds`: what this feature's messages need besides seeing and sending.
 */
export async function checkPostChannel(server: ServerRef, channelId: string, alsoNeeds: readonly PermissionName[] = []): Promise<DiscordChannel> {
  const channel = await checkChannel(server, channelId, POST_CHANNELS);
  const allowed = await botPermissionsIn(channelId);
  const names: PermissionName[] = ["ViewChannel", "SendMessages", ...alsoNeeds];
  const missing = names.filter((name) => !hasPermission(allowed, DiscordPermission[name])).map((name) => BOT_PERMISSIONS[name].label);
  if (missing.length > 0) {
    throw new ActionError(`The bot can't post in #${channel.name} yet. In Discord, give it ${missing.join(", ")} in that channel, then save again.`);
  }
  return channel;
}

export const mayPing = (permissions: string): boolean => hasPermission(permissions, DiscordPermission.MentionEveryone);

/** Whether the Discord account that added the bot may ping everyone in a channel. The server's owner always may. */
async function accountMayPing({ guild_id: guildId, added_by_discord_user_id: accountId }: DiscordServer, channelId: string): Promise<boolean> {
  if (!accountId) return false;
  if (mayPing(await permissionsIn(channelId, accountId))) return true;
  try {
    return (await new DiscordApi({ guildId, botToken: env.DISCORD_BOT_TOKEN }).guilds.getGuild()).owner_id === accountId;
  } catch (error) {
    if (error instanceof DiscordApiError) throw new DiscordSilentError();
    throw error;
  }
}

/** `pingsEveryRole`: the bot may also ping a role that members can't mention themselves. */
async function checkRolePing(server: ServerRef, roleId: string, pingsEveryRole: boolean): Promise<void> {
  await askServer(server, ({ roles }): Answer<DiscordRole> => {
    const found = roles.find(({ id }) => id === roleId);
    if (!found || roleId === server.guild_id) return { refused: ROLE_GONE };
    if (found.mentionable || pingsEveryRole) return { found };
    return {
      refused: `The bot can't ping @${found.name} yet. In Discord, open that role's settings and switch on "Allow anyone to @mention this role", then save again.`,
    };
  });
}

/** Whether a post can ping a role in a channel that the bot makes itself, like a ticket's: what the category says about pings doesn't count there. */
export async function checkPingInOwnChannel(server: ServerRef, roleId: string): Promise<void> {
  const allowed = await botPermissionsInServer(server.guild_id).catch((error: unknown) => {
    throw error instanceof DiscordApiError ? new DiscordSilentError() : error;
  });
  await checkRolePing(server, roleId, mayPing(allowed));
}

/**
 * Whether a post in this channel can ping them. Discord shows a ping that isn't
 * allowed as plain text and tells nobody. Everyone and here also need the
 * permission on the Discord account that added the bot, so nobody gets more
 * through the bot than they have themselves.
 */
export async function checkPing(server: DiscordServer, channelId: string, ping: AlertPing): Promise<void> {
  if (ping === null) return;
  const botMay = mayPing(await botPermissionsIn(channelId));
  if (ping === "everyone" || ping === "here") {
    if (!(await accountMayPing(server, channelId))) {
      throw new ActionError(`Your Discord account can't ping @${ping} in that channel, so the bot can't do it for you. Pick a role or nobody.`);
    }
    if (!botMay) {
      throw new ActionError(`The bot can't ping @${ping} there yet. In Discord, give it ${BOT_PERMISSIONS.MentionEveryone.label} in that channel, then save again.`);
    }
    return;
  }
  await checkRolePing(server, ping, botMay);
}
