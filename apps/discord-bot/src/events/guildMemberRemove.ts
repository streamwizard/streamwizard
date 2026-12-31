import { Events } from "discord.js";
import type { BotEvent } from "@/types/discord";
import { ticketOpenerLeft } from "@/lib/tickets/close/departed";

// Closes the tickets of whoever left.
// (What we counted about them goes in events/privacy/guildMemberRemove.ts. The leave itself is logged by events/server-log/memberLeft.ts.)
export default {
  name: Events.GuildMemberRemove,
  execute: (member) => ticketOpenerLeft(member.guild, member.id),
} satisfies BotEvent<typeof Events.GuildMemberRemove>;
