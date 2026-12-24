import { Events } from "discord.js";
import { memberJoined } from "@/modules/members/linked-viewers";
import type { BotEvent } from "@/types/discord";

// A linked viewer came into a streamer's server, or somebody came back whose roles waited for them.
export default {
  name: Events.GuildMemberAdd,
  execute: (member) => memberJoined(member.guild, member.id),
} satisfies BotEvent<typeof Events.GuildMemberAdd>;
