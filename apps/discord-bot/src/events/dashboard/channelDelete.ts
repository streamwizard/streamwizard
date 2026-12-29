import { Events } from "discord.js";
import { serverChanged } from "@/modules/servers/dashboard-signal";
import type { BotEvent } from "@/types/discord";

export default {
  name: Events.ChannelDelete,
  execute(channel) {
    if (!channel.isDMBased()) serverChanged(channel.guildId);
  },
} satisfies BotEvent<typeof Events.ChannelDelete>;
