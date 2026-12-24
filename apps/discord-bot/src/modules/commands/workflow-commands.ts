import type { RESTPostAPIApplicationCommandsJSONBody } from "discord.js";
import { discordCommandsOf } from "@/modules/workflows/commands";

/**
 * The slash commands a streamer's own workflows add to a server. Throws when
 * they can't be read: an empty list takes the commands out of the server.
 */
export const workflowCommands = (guildId: string): Promise<RESTPostAPIApplicationCommandsJSONBody[]> => discordCommandsOf(guildId);
