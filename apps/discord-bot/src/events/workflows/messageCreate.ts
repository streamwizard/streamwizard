import { Events } from "discord.js";
import { hearPollResult } from "@/modules/workflows/polls";
import type { BotEvent } from "@/types/discord";

// Discord's own message with the result of a poll.
export default {
  name: Events.MessageCreate,
  execute: hearPollResult,
} satisfies BotEvent<typeof Events.MessageCreate>;
