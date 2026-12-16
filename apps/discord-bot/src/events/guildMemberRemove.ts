import { Events } from "discord.js";
import { reportError } from "@repo/sentry";
import type { BotEvent } from "@/types/discord";
import { closeTicketsOfDepartedMember } from "@/lib/tickets";
import { eraseMemberActivity } from "@/lib/activity/member-privacy";

// Whoever opened a ticket and left can't answer in it anymore. Servers that
// turned "close when the opener leaves" on get those tickets saved and closed.
// A member who leaves also has their activity stats (/rank, /leaderboard,
// /recap) erased for this server. An opt-out from /privacy stays, so a member
// who rejoins is still not tracked.
// (The leave itself is logged by events/server-log/memberLeft.ts.)
export default {
  name: Events.GuildMemberRemove,
  async execute(member) {
    await Promise.all([
      closeTicketsOfDepartedMember(member.guild, member.id),
      eraseMemberActivity(member.guild.id, member.id, { optOut: false }).catch((error) =>
        reportError(error, "activity.erase-departed-member", { guildId: member.guild.id }),
      ),
    ]);
  },
} satisfies BotEvent<typeof Events.GuildMemberRemove>;
