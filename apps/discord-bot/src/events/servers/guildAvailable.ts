import { Events } from "discord.js";
import { serverIsBack } from "@/modules/servers/lifecycle/server-checks";
import type { BotEvent } from "@/types/discord";

// Discord also sends this for every server while the bot starts. The check
// after the start is for those.
export default {
  name: Events.GuildAvailable,
  execute(guild) {
    if (guild.client.isReady()) serverIsBack(guild.id);
  },
} satisfies BotEvent<typeof Events.GuildAvailable>;
