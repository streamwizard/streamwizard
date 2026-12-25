import {
  DiscordAPIError,
  DiscordjsError,
  DiscordjsErrorCodes,
  PermissionFlagsBits,
  RESTJSONErrorCodes,
  type Guild,
} from "discord.js";
import { isMessageChannel, missingPermissions, type MessageChannel } from "@/lib/channel-checks";
import { findBotMember } from "@/lib/find-member";

/** The permissions a post can need, in the words of Discord's settings. */
export const POST_PERMISSIONS = {
  view: [PermissionFlagsBits.ViewChannel, "View Channel"],
  send: [PermissionFlagsBits.SendMessages, "Send Messages"],
  embeds: [PermissionFlagsBits.EmbedLinks, "Embed Links"],
  files: [PermissionFlagsBits.AttachFiles, "Attach Files"],
} as const;

export type PostPlace =
  | { channel: MessageChannel }
  /** Deleted, or in another server, or not a channel for messages. */
  | { problem: "channel_gone" }
  /** `missing` names the permissions. Empty when the bot can't even see the channel. */
  | { problem: "missing_permission"; missing: string[]; name: string | null };

const hasCode = (error: unknown, code: number): boolean => error instanceof DiscordAPIError && error.code === code;

/**
 * A channel of this server and whether the bot can post in it. The id comes
 * from the settings, so it can be of a channel that is gone since. Throws when
 * Discord doesn't say.
 */
export async function findPostPlace(
  guild: Guild,
  channelId: string,
  needed: readonly (keyof typeof POST_PERMISSIONS)[],
): Promise<PostPlace> {
  let channel;
  try {
    channel = await guild.channels.fetch(channelId);
  } catch (error) {
    if (hasCode(error, RESTJSONErrorCodes.UnknownChannel)) return { problem: "channel_gone" };
    if (error instanceof DiscordjsError && error.code === DiscordjsErrorCodes.GuildChannelUnowned)
      return { problem: "channel_gone" };
    if (hasCode(error, RESTJSONErrorCodes.MissingAccess))
      return { problem: "missing_permission", missing: [], name: null };
    throw error;
  }
  if (!isMessageChannel(channel)) return { problem: "channel_gone" };
  // Without its own member the bot can't tell what it may do, which isn't the same as nothing.
  await findBotMember(guild);
  const missing = missingPermissions(
    guild,
    channel,
    needed.map((name) => POST_PERMISSIONS[name]),
  );
  return missing.length > 0 ? { problem: "missing_permission", missing, name: channel.name } : { channel };
}

/** What Discord's answer to a post says about the place or the message. Null when it says nothing about them. */
export function postProblem(error: unknown): "channel_gone" | "missing_permission" | "message_refused" | null {
  if (!(error instanceof DiscordAPIError)) return null;
  if (error.code === RESTJSONErrorCodes.UnknownChannel) return "channel_gone";
  if (error.code === RESTJSONErrorCodes.MissingAccess || error.code === RESTJSONErrorCodes.MissingPermissions)
    return "missing_permission";
  return error.status === 400 ? "message_refused" : null;
}
