import { getDiscordChannelMemberPermissions } from "../channels/channels";
import { DiscordMemberNotFoundError } from "../errors";
import { DiscordGuildsClient } from "../guilds/guilds";
import { DiscordPermission, hasPermission } from "../roles/permissions";

export type PingRefusal =
  /** The role isn't in the server. */
  | "role_gone"
  /** The Discord account that added the bot may not ping everyone there itself. */
  | "adder_may_not"
  /** The bot misses Mention Everyone there. */
  | "bot_may_not";

export interface PingCheck {
  guildId: string;
  channelId: string;
  /** "everyone", "here" or the id of a role. */
  ping: string;
  /** The Discord account that added the bot. Null when it deleted its StreamWizard account. */
  addedBy: string | null;
  /** Null when it isn't known. Discord then decides by itself. */
  botId: string | null;
  /** Runs before each request, for an app that spreads its requests. When it throws, nothing more is asked. */
  beforeAsking?: () => Promise<void>;
}

/**
 * Why a message of the bot may not ping these people in this channel, or null
 * when it may. Ask before each message: Discord posts a ping that isn't allowed
 * as plain text and notifies nobody, without an error. Everyone and here also
 * need the permission on the account that added the bot, so nobody gets more
 * through the bot than they have themselves. Throws when Discord couldn't be
 * asked: that is never a no.
 */
export async function whyPingNotAllowed({ guildId, channelId, ping, addedBy, botId, beforeAsking }: PingCheck): Promise<PingRefusal | null> {
  const guilds = new DiscordGuildsClient({ guildId });
  const mayMentionEveryone = async (userId: string): Promise<boolean> => {
    await beforeAsking?.();
    return hasPermission(await getDiscordChannelMemberPermissions(channelId, userId), DiscordPermission.MentionEveryone);
  };

  if (ping === "everyone" || ping === "here") {
    if (!addedBy) return "adder_may_not";
    try {
      if (!(await mayMentionEveryone(addedBy))) {
        await beforeAsking?.();
        // Discord counts somebody's roles there, and an owner may do everything without any.
        if ((await guilds.getGuild()).owner_id !== addedBy) return "adder_may_not";
      }
    } catch (error) {
      if (error instanceof DiscordMemberNotFoundError) return "adder_may_not";
      throw error;
    }
  } else {
    // @everyone is in the list as a role with the server's own id.
    if (ping === guildId) return "role_gone";
    await beforeAsking?.();
    const role = (await guilds.listRoles()).find(({ id }) => id === ping);
    if (!role) return "role_gone";
    if (role.mentionable) return null;
  }
  return !botId || (await mayMentionEveryone(botId)) ? null : "bot_may_not";
}
