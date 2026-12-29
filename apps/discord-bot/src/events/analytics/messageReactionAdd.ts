import { Events } from "discord.js";
import { countReaction } from "@/modules/analytics/listeners";
import type { BotEvent } from "@/types/discord";

export default {
  name: Events.MessageReactionAdd,
  execute: (reaction, user) => countReaction(reaction, user),
} satisfies BotEvent<typeof Events.MessageReactionAdd>;
