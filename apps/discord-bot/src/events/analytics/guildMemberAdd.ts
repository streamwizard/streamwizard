import { Events } from "discord.js";
import { countMember } from "@/modules/analytics/listeners";
import type { BotEvent } from "@/types/discord";

export default {
  name: Events.GuildMemberAdd,
  execute: (member) => countMember(member, "joins"),
} satisfies BotEvent<typeof Events.GuildMemberAdd>;
