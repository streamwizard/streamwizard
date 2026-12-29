import { Events } from "discord.js";
import { roleLooksDifferent, serverChanged } from "@/modules/servers/dashboard-signal";
import type { BotEvent } from "@/types/discord";

// Another name, colour, place, or what it may do. The bot's own role counts too:
// that says what the bot may do and which roles it can give.
export default {
  name: Events.GuildRoleUpdate,
  execute(before, after) {
    if (roleLooksDifferent(before, after)) serverChanged(after.guild.id);
  },
} satisfies BotEvent<typeof Events.GuildRoleUpdate>;
