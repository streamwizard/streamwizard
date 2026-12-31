import { Events } from "discord.js";
import { reconcileServerChannels } from "@/lib/voice/lifecycle";
import { isOwnServer } from "@/modules/servers/access";
import type { BotEvent } from "@/types/discord";

// Our own server is back after an outage at Discord, or the bot has a new
// connection. While the bot starts, the ready event does this. Streamers'
// servers get it from the server check.
export default {
  name: Events.GuildAvailable,
  async execute(guild) {
    if (guild.client.isReady() && (await isOwnServer(guild.id))) await reconcileServerChannels(guild);
  },
} satisfies BotEvent<typeof Events.GuildAvailable>;
