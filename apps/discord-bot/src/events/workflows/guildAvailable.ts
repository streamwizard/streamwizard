import { Events } from "discord.js";
import { startOver } from "@/modules/workflows/role-watch";
import type { BotEvent } from "@/types/discord";

// Back after an outage at Discord, or the bot has a new connection.
export default {
  name: Events.GuildAvailable,
  execute: (guild) => startOver(guild.id),
} satisfies BotEvent<typeof Events.GuildAvailable>;
