import { Events } from "discord.js";
import { recordReaction } from "@/lib/activity/activity-tracker";
import { isOwnServer } from "@/modules/servers/access";
import type { BotEvent } from "../types/discord";

export default {
  name: Events.MessageReactionAdd,
  async execute(reaction, user) {
    const { guildId } = reaction.message;
    if (guildId && (await isOwnServer(guildId))) void recordReaction(reaction, user);
  },
} satisfies BotEvent<typeof Events.MessageReactionAdd>;
