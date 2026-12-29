import { Events } from "discord.js";
import { countMessage } from "@/modules/analytics/listeners";
import type { BotEvent } from "@/types/discord";

export default {
  name: Events.MessageCreate,
  execute: countMessage,
} satisfies BotEvent<typeof Events.MessageCreate>;
