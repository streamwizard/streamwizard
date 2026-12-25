import { Events } from "discord.js";
import { checkManagerAfterMemberChange } from "@/modules/servers/lifecycle/manager-check";
import type { BotEvent } from "@/types/discord";

// Whoever added the bot may have got or lost a role that manages the server.
export default {
  name: Events.GuildMemberUpdate,
  execute: (_oldMember, newMember) => checkManagerAfterMemberChange(newMember.guild, newMember.id),
} satisfies BotEvent<typeof Events.GuildMemberUpdate>;
