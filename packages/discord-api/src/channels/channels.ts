import type { DiscordChannel, DiscordInvite } from "../guilds/types";
import { discordRequest } from "../lib/request";
import { route } from "../lib/route";

/**
 * One channel or thread. Throws DiscordUnknownChannelError when it was deleted
 * and DiscordForbiddenError when the bot can't see it.
 */
export async function getDiscordChannel(channelId: string): Promise<DiscordChannel> {
  return discordRequest(route`/channels/${channelId}`, { failed: `Couldn't read channel ${channelId}` });
}

/**
 * Renames a channel. Needs Manage Channels, and Connect for a voice channel.
 * Discord allows only a few renames of one channel in ten minutes, so rename
 * only when the name is really different.
 */
export async function renameDiscordChannel(channelId: string, name: string, reason?: string): Promise<DiscordChannel> {
  return discordRequest(route`/channels/${channelId}`, {
    method: "PATCH",
    body: { name },
    reason,
    failed: `Couldn't rename channel ${channelId}`,
  });
}

/**
 * What a member may do in a channel, with the channel's own rules counted (see
 * hasPermission). A thread goes by the channel it is in. Works for the bot
 * itself too. The bot has to see the channel, and be able to join it when it is
 * a voice channel; otherwise this throws DiscordForbiddenError.
 */
export async function getDiscordChannelMemberPermissions(channelId: string, discordUserId: string): Promise<string> {
  const { permissions } = await discordRequest<{ permissions: string }>(
    route`/channels/${channelId}/permissions/member/${discordUserId}`,
    { failed: `Couldn't read a member's permissions in channel ${channelId}` },
  );
  return permissions;
}

export interface DiscordCreateInviteInput {
  /** In seconds, at most 604800 (7 days). 0 for a link that never ends. */
  max_age: number;
  /** At most 100. 0 for no limit. */
  max_uses: number;
  /** Shown in the server's audit log. */
  reason?: string;
}

/**
 * Makes a link to join the server at this channel. Needs Create Invite. It is
 * always a new one: Discord would otherwise give back a link the bot made
 * before, and then two purposes share one count.
 */
export async function createDiscordInvite(channelId: string, { reason, ...invite }: DiscordCreateInviteInput): Promise<DiscordInvite> {
  return discordRequest(route`/channels/${channelId}/invites`, {
    method: "POST",
    body: { ...invite, unique: true },
    reason,
    failed: `Couldn't make an invite for channel ${channelId}`,
  });
}
