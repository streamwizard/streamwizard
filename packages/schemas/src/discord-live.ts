import { z } from "zod";
import { snowflakeSchema } from "./ids";

/**
 * Something in a streamer's Discord server is different: a channel, a role, or
 * what the bot may do there. The Discord bot sends it into the owner's room, and
 * their open dashboard asks for the lists again. It only says which server: the
 * dashboard checks for itself what this account may see.
 */
export const DISCORD_SERVER_CHANGED_EVENT = "streamwizard.discord_server_changed";

export const discordServerChangedSchema = z.object({ guild_id: snowflakeSchema });
export type DiscordServerChanged = z.infer<typeof discordServerChangedSchema>;
