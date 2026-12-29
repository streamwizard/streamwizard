import { Events } from "discord.js";
import { listenToBoosts } from "@/modules/welcome/boosts";
import type { BotEvent } from "../../types/discord";

export default {
  name: Events.ClientReady,
  once: true,
  async execute(client) {
    listenToBoosts(client);
  },
} satisfies BotEvent<typeof Events.ClientReady>;
