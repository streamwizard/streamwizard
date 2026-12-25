import { Events } from "discord.js";
import { inviteTracker } from "@/modules/invites/live-tracker";
import { expectMissedLeaves } from "@/modules/invites/missed-leaves";
import type { BotEvent } from "@/types/discord";

// Back after an outage at Discord, or the bot has a new connection. Who came
// and went in the meantime was never told, so the counts from before are no use.
export default {
  name: Events.GuildAvailable,
  async execute(guild) {
    expectMissedLeaves(guild);
    if (inviteTracker.follows(guild.id)) await inviteTracker.startOver(guild.id);
  },
} satisfies BotEvent<typeof Events.GuildAvailable>;
