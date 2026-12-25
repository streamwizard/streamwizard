import { Events } from "discord.js";
import { welcomeNewMember } from "@/modules/welcome/new-members";
import type { BotEvent } from "../../types/discord";

// The join role and the welcome message of a streamer's server. Our own
// server has its own in src/events/guildMemberAdd.ts.
export default {
  name: Events.GuildMemberAdd,
  execute: welcomeNewMember,
} satisfies BotEvent<typeof Events.GuildMemberAdd>;
