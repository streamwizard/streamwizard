import { Events } from "discord.js";
import { channelLooksDifferent, serverChanged } from "@/modules/servers/dashboard-signal";
import type { BotEvent } from "@/types/discord";

// Another name, place, kind, or who may see it.
export default {
  name: Events.ChannelUpdate,
  execute(before, after) {
    if (before.isDMBased() || after.isDMBased()) return;
    if (channelLooksDifferent(before, after)) serverChanged(after.guildId);
  },
} satisfies BotEvent<typeof Events.ChannelUpdate>;
