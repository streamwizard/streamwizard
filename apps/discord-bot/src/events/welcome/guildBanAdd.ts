import { Events } from "discord.js";
import { noteBan } from "@/modules/welcome/departures";
import type { BotEvent } from "../../types/discord";

// Somebody who was banned gets no leave message.
export default {
  name: Events.GuildBanAdd,
  async execute(ban) {
    noteBan(ban);
  },
} satisfies BotEvent<typeof Events.GuildBanAdd>;
