import { Events } from "discord.js";
import { sayGoodbye } from "@/modules/welcome/departures";
import type { BotEvent } from "../../types/discord";

// The leave message of a streamer's server.
export default {
  name: Events.GuildMemberRemove,
  execute: sayGoodbye,
} satisfies BotEvent<typeof Events.GuildMemberRemove>;
