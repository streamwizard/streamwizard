import { type Invite, InviteFlags } from "discord.js";
import type { Link } from "./link-uses";
import { inviteTracker } from "./live-tracker";

/** The same as list-links.ts makes of Discord's list, from what an event or a new invite says. */
const linkOf = (invite: Invite): Link => ({
  code: invite.code,
  uses: invite.uses ?? 0,
  channelId: invite.channelId,
  inviterDiscordUserId: invite.inviterId,
  maxUses: invite.maxUses,
  createdAt: invite.createdAt?.toISOString() ?? null,
  expiresAt: invite.expiresAt?.toISOString() ?? null,
});

/** Somebody made an invite link. */
export function inviteMade(invite: Invite): void {
  // For a guest in a voice channel, who doesn't become a member.
  if (!invite.guild || invite.flags.has(InviteFlags.IsGuestInvite)) return;
  inviteTracker.linkMade(invite.guild.id, linkOf(invite));
}

/** The bot made an invite link for the owner of a temporary voice channel. Never throws. */
export async function voiceInviteMade(invite: Invite): Promise<void> {
  if (invite.guild) await inviteTracker.voiceLinkMade(invite.guild.id, linkOf(invite));
}
