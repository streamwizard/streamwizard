"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { reportError } from "@repo/sentry";
import { supabaseAdmin } from "@repo/supabase/next/admin";
import { blockServer, getServer, markServerRemoved, unblockServer } from "@repo/supabase/queries/discord/servers/servers";
import { logged } from "@/lib/admin-log/logged";
import { DashboardError, parseInput, requireDiscordAdmin, toActionError, type DiscordActionResult } from "@/lib/discord/action";
import { discordBot } from "@/lib/discord/bot-bridge";
import { snowflakeSchema } from "@/schemas/discord";

// Staff's off switch for one streamer's server. It works for any server id,
// also one without a row: a block outlives the server's data and its owner.

const blockSchema = z.object({
  guildId: snowflakeSchema,
  reason: z.string().trim().min(1, "Write down why you turn it off.").max(500, "Keep the reason under 500 characters."),
});

/**
 * Turns the bot off in a server and has it leave. Doing it again changes the
 * reason and asks the bot to leave once more. The block is saved first, so a
 * bot that can't be reached is a warning: nothing new starts there either way.
 */
export async function blockServerAction(input: { guildId: string; reason: string }): Promise<DiscordActionResult> {
  try {
    const { userId, guildId: ownGuildId } = await requireDiscordAdmin();
    const { guildId, reason } = parseInput(blockSchema, input);
    if (guildId === ownGuildId) throw new DashboardError("That's our own server. The bot can't be turned off there.");

    const server = await getServer(supabaseAdmin, guildId);
    await logged(userId, "discord.block-server", { userId: server?.user_id, target: guildId }, () =>
      blockServer(supabaseAdmin, { guildId, blockedBy: userId, reason }),
    );
    const left = server && !server.removed_at ? await leave(guildId) : true;
    revalidatePath("/discord/servers");
    return {
      error: null,
      warning: left ? null : "Turned off, but the bot didn't confirm that it left. Nothing new starts there. Turn it off again to retry.",
    };
  } catch (error) {
    return toActionError(error, "block server", "Couldn't turn the bot off there. Try again?");
  }
}

/** Has the bot leave. False when it may still be in the server. */
async function leave(guildId: string): Promise<boolean> {
  const answer = await discordBot.leaveServer(guildId);
  if (!answer.ok && !(answer.reason === "refused" && answer.code === "not_in_server")) return false;
  try {
    // The bot saves this too once Discord tells it, but not for a server it was already out of.
    await markServerRemoved(supabaseAdmin, guildId);
  } catch (error) {
    reportError(error, "discord.block-server.removed", { guildId });
  }
  return true;
}

/** Lets the bot in again. In a server it never left, it goes on from now; otherwise the owner adds it again. */
export async function unblockServerAction(input: { guildId: string }): Promise<DiscordActionResult> {
  try {
    const { userId } = await requireDiscordAdmin();
    const guildId = parseInput(snowflakeSchema, input?.guildId);

    const server = await getServer(supabaseAdmin, guildId);
    await logged(userId, "discord.unblock-server", { userId: server?.user_id, target: guildId }, () =>
      unblockServer(supabaseAdmin, guildId),
    );
    const told = server && !server.removed_at ? await discordBot.refreshServer(guildId) : null;
    revalidatePath("/discord/servers");
    return {
      error: null,
      warning: told && !told.ok ? "Allowed again, but the bot didn't confirm. It notices within a few minutes." : null,
    };
  } catch (error) {
    return toActionError(error, "unblock server", "Couldn't allow the bot there. Try again?");
  }
}
