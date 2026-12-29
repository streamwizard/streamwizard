import { Events } from "discord.js";
import { countMember } from "@/modules/analytics/listeners";
import type { BotEvent } from "@/types/discord";

export default {
  name: Events.GuildMemberRemove,
  execute: (member) => countMember(member, "leaves"),
} satisfies BotEvent<typeof Events.GuildMemberRemove>;
