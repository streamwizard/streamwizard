import { Events, GuildMemberFlags } from "discord.js";
import { inviteTracker } from "@/modules/invites/live-tracker";
import type { BotEvent } from "@/types/discord";

// Which invite link brought them in? Bots are added without one, and a guest in
// a voice channel isn't a member.
export default {
  name: Events.GuildMemberAdd,
  async execute(member) {
    if (member.user.bot || member.flags.has(GuildMemberFlags.IsGuest) || !member.joinedAt) return;
    await inviteTracker.joined(member.guild.id, { discordUserId: member.id, joinedAt: member.joinedAt });
  },
} satisfies BotEvent<typeof Events.GuildMemberAdd>;
