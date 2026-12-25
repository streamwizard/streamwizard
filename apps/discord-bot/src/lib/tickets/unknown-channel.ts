import { ChannelType, DiscordAPIError, RESTJSONErrorCodes, type Guild, type TextChannel } from "discord.js";

/** Whether Discord answered that the channel doesn't exist (anymore), as opposed to not answering properly. */
export const isUnknownChannel = (error: unknown): boolean =>
  error instanceof DiscordAPIError && error.code === RESTJSONErrorCodes.UnknownChannel;

/** A ticket's channel. Null when it is gone. Throws when Discord couldn't say. */
export async function findTicketChannel(guild: Guild, channelId: string): Promise<TextChannel | null> {
  const channel = await guild.channels.fetch(channelId).catch((error: unknown) => {
    if (isUnknownChannel(error)) return null;
    throw error;
  });
  return channel?.type === ChannelType.GuildText ? channel : null;
}
