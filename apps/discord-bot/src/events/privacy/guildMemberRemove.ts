import { Events } from "discord.js";
import { forgetLeaver } from "@/modules/privacy/leavers";
import type { BotEvent } from "@/types/discord";

// Somebody left, was kicked or was banned: what we counted about them goes.
export default {
  name: Events.GuildMemberRemove,
  execute: (member) => forgetLeaver(member.guild.id, member.id),
} satisfies BotEvent<typeof Events.GuildMemberRemove>;
