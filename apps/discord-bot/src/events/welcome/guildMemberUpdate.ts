import { Events } from "discord.js";
import { welcomeAfterRules } from "@/modules/welcome/new-members";
import type { BotEvent } from "../../types/discord";

// Somebody accepted the rules of a streamer's server: their join role and
// welcome waited for that.
export default {
  name: Events.GuildMemberUpdate,
  execute: welcomeAfterRules,
} satisfies BotEvent<typeof Events.GuildMemberUpdate>;
