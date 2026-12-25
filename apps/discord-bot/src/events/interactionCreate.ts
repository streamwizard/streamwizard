import { Events } from "discord.js";
import { routeInteraction } from "@/modules/interactions/route";
import type { BotEvent } from "../types/discord";

export default {
  name: Events.InteractionCreate,
  execute: routeInteraction,
} satisfies BotEvent<typeof Events.InteractionCreate>;
