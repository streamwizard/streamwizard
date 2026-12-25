import { Events } from "discord.js";
import { memberLeft } from "@/modules/members/linked-viewers";
import type { BotEvent } from "@/types/discord";

// Somebody left a streamer's server, was kicked or was banned: Discord took their roles.
export default {
  name: Events.GuildMemberRemove,
  execute: (member) => memberLeft(member.guild, member.id),
} satisfies BotEvent<typeof Events.GuildMemberRemove>;
