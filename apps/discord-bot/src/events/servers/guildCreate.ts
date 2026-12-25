import { Events } from "discord.js";
import { expectLink } from "@/modules/servers/lifecycle/arrivals";
import type { BotEvent } from "@/types/discord";

// The bot was added to a server while it was running.
export default {
  name: Events.GuildCreate,
  execute: (guild) => expectLink(guild),
} satisfies BotEvent<typeof Events.GuildCreate>;
