import { Events } from "discord.js";
import { serverGone } from "@/modules/servers/lifecycle/arrivals";
import type { BotEvent } from "@/types/discord";

// The bot left or was removed. discord.js has another event for an outage
// (GuildUnavailable), so this one is always real.
export default {
  name: Events.GuildDelete,
  execute: (guild) => serverGone(guild.id),
} satisfies BotEvent<typeof Events.GuildDelete>;
