import { Events } from "discord.js";
import { checkManagerAfterMemberChange } from "@/modules/servers/lifecycle/manager-check";
import type { BotEvent } from "@/types/discord";

// Whoever added the bot left the server.
export default {
  name: Events.GuildMemberRemove,
  execute: (member) => checkManagerAfterMemberChange(member.guild, member.id),
} satisfies BotEvent<typeof Events.GuildMemberRemove>;
