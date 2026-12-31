import { Events } from "discord.js";
import { closeTicketsOfMissedLeavers } from "@/lib/tickets/close/departed";
import type { BotEvent } from "@/types/discord";

// Back after an outage at Discord, or the bot has a new connection. While the
// bot starts, the ready event does this.
export default {
  name: Events.GuildAvailable,
  async execute(guild) {
    if (guild.client.isReady()) await closeTicketsOfMissedLeavers(guild);
  },
} satisfies BotEvent<typeof Events.GuildAvailable>;
