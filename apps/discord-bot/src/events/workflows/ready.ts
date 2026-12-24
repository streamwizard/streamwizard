import { Events } from "discord.js";
import { startWorkflows } from "@/modules/workflows/jobs";
import type { BotEvent } from "@/types/discord";

export default {
  name: Events.ClientReady,
  once: true,
  execute: startWorkflows,
} satisfies BotEvent<typeof Events.ClientReady>;
