import { Events } from "discord.js";
import { inviteTracker } from "@/modules/invites/live-tracker";
import type { BotEvent } from "@/types/discord";

// The bot isn't in the server anymore. Should it come back, the counts from before are no use.
export default {
  name: Events.GuildDelete,
  execute: (guild) => inviteTracker.forget(guild.id),
} satisfies BotEvent<typeof Events.GuildDelete>;
