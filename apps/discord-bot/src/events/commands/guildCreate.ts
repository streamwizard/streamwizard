import { Events } from "discord.js";
import { markCommandsDirty } from "@/modules/commands/schedule";
import type { BotEvent } from "@/types/discord";

// Added to a server while the bot runs. A streamer's server gets its commands
// once it is linked; this is for our own, and for commands somebody left behind
// in one that is nobody's.
export default {
  name: Events.GuildCreate,
  execute: (guild) => markCommandsDirty(guild.id),
} satisfies BotEvent<typeof Events.GuildCreate>;
