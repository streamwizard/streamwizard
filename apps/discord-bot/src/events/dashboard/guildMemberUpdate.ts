import { Events } from "discord.js";
import { serverChanged } from "@/modules/servers/dashboard-signal";
import type { BotEvent } from "@/types/discord";

// The bot itself got or lost a role, so it may do something else now.
export default {
  name: Events.GuildMemberUpdate,
  execute(_before, after) {
    if (after.id === after.client.user.id) serverChanged(after.guild.id);
  },
} satisfies BotEvent<typeof Events.GuildMemberUpdate>;
