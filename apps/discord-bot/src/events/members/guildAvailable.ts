import { Events } from "discord.js";
import { expectMissedMembers } from "@/modules/members/linked-viewers";
import type { BotEvent } from "@/types/discord";

// Back after an outage at Discord, or the bot has a new connection. Who came
// and went in the meantime was never told.
export default {
  name: Events.GuildAvailable,
  execute: (guild) => expectMissedMembers(guild),
} satisfies BotEvent<typeof Events.GuildAvailable>;
