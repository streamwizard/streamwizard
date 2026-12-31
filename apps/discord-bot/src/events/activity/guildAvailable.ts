import { Events } from "discord.js";
import { recheckVoiceSessions } from "@/lib/activity/activity-tracker";
import { isOwnServer } from "@/modules/servers/access";
import type { BotEvent } from "@/types/discord";

// Back after an outage at Discord, or the bot has a new connection. While the
// bot starts, the ready event does this.
export default {
  name: Events.GuildAvailable,
  async execute(guild) {
    if (guild.client.isReady() && (await isOwnServer(guild.id))) await recheckVoiceSessions(guild);
  },
} satisfies BotEvent<typeof Events.GuildAvailable>;
