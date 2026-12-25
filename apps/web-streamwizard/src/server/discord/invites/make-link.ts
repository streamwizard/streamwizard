import "server-only";

import { createDiscordInvite, DiscordErrorCode, DiscordForbiddenError, type DiscordInvite, DiscordRefusedError } from "@repo/discord-api";
import { reportError } from "@repo/sentry";
import { supabaseAdmin } from "@repo/supabase/next/admin";
import { saveInviteLink } from "@repo/supabase/queries/discord/servers/invites";
import type { DiscordServer } from "@repo/supabase/queries/discord/servers/servers";
import { ActionError } from "@/lib/action-error";
import { POST_CHANNELS } from "@/lib/discord/picker-options";
import { checkChannel } from "@/server/discord/servers/checked-ids";

/** Makes the link in Discord: it never runs out, and anybody can use it. */
async function askDiscord(channelId: string, channelName: string): Promise<DiscordInvite> {
  try {
    return await createDiscordInvite(channelId, { max_age: 0, max_uses: 0, reason: "Made on StreamWizard's invites page" });
  } catch (error) {
    if (error instanceof DiscordForbiddenError) {
      throw new ActionError(`The bot may not make invites for #${channelName}. Give it Create Invite in that channel, or pick another one.`);
    }
    if (error instanceof DiscordRefusedError && error.code === DiscordErrorCode.MaxInvites) {
      throw new ActionError("Your server has as many invite links as Discord allows. Delete a few in your server settings, then try again.");
    }
    throw error;
  }
}

/**
 * Makes a named link to join a server. `named` is false when Discord made it
 * and we couldn't save its name: the bot lists the link by itself, so making a
 * second one would only leave the first one behind.
 */
export async function makeInviteLink(
  server: Pick<DiscordServer, "guild_id" | "user_id">,
  { channelId, name }: { channelId: string; name: string },
): Promise<{ code: string; named: boolean }> {
  const channel = await checkChannel(server, channelId, POST_CHANNELS);
  const invite = await askDiscord(channelId, channel.name);
  try {
    await saveInviteLink(
      supabaseAdmin,
      server.guild_id,
      {
        code: invite.code,
        uses: invite.uses,
        channelId,
        inviterDiscordUserId: invite.inviter?.id ?? null,
        maxUses: invite.max_uses,
        createdAt: invite.created_at,
        expiresAt: invite.expires_at,
      },
      { source: "dashboard", name },
    );
    return { code: invite.code, named: true };
  } catch (error) {
    reportError(error, "discord.invites.save", { guildId: server.guild_id });
    return { code: invite.code, named: false };
  }
}
