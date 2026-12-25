import { Events } from "discord.js";
import { memberLeft } from "@/modules/invites/missed-leaves";
import type { BotEvent } from "@/types/discord";

// Whoever came in through a link didn't stay.
export default {
  name: Events.GuildMemberRemove,
  execute: (member) => memberLeft(member.guild, member.id),
} satisfies BotEvent<typeof Events.GuildMemberRemove>;
