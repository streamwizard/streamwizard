import { Events } from "discord.js";
import { hearBoostMessage } from "@/modules/welcome/boosts";
import type { BotEvent } from "../../types/discord";

// Discord's own message about a boost: the boost message of a streamer's
// server follows it. The first boost of somebody also comes in through
// listenToBoosts (ready.ts).
export default {
  name: Events.MessageCreate,
  execute: hearBoostMessage,
} satisfies BotEvent<typeof Events.MessageCreate>;
