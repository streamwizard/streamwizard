import { DiscordAPIError, RESTJSONErrorCodes, type Guild, type GuildMember } from "discord.js";

/** Somebody in this server, from memory when the bot knows them. Null when they aren't in it. Throws when Discord doesn't say. */
export async function findMember(guild: Guild, discordUserId: string): Promise<GuildMember | null> {
  try {
    return await guild.members.fetch(discordUserId);
  } catch (error) {
    if (error instanceof DiscordAPIError && error.code === RESTJSONErrorCodes.UnknownMember) return null;
    throw error;
  }
}

/** The bot itself in this server, from memory or from Discord. */
export const findBotMember = async (guild: Guild): Promise<GuildMember> => guild.members.me ?? guild.members.fetchMe();
