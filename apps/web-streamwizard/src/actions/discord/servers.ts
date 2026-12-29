"use server";

import { revalidatePath } from "next/cache";
import type { z } from "zod";
import { supabaseAdmin } from "@repo/supabase/next/admin";
import { getServerOfUser } from "@repo/supabase/queries/discord/servers/servers";
import { ActionError, toActionError } from "@/lib/action-error";
import { tryAuthContext } from "@/lib/auth";
import { DISCORD_HOME } from "@/lib/discord/pages";
import { SIGNED_OUT } from "@/lib/workflows/new-workflow";
import { discordServerSchema } from "@/schemas/discord";
import { type DiscordActionResult, NOT_YOURS } from "@/server/discord/servers/action";
import { leaveDiscordServer } from "@/server/discord/servers/bot";
import { deleteDiscordServer } from "@/server/discord/servers/delete-data";

// Getting rid of a server. The only thing that counts here is that it is
// theirs: it works without an invite, for a server that is paused, and for
// somebody who can't manage it in Discord any more.

type ServerInput = z.input<typeof discordServerSchema>;

async function onOwnServer(input: ServerInput, tag: string, failed: string, run: (guildId: string) => Promise<void>): Promise<DiscordActionResult> {
  const auth = await tryAuthContext();
  if (!auth) return { success: false, error: SIGNED_OUT };
  const parsed = discordServerSchema.safeParse(input);
  if (!parsed.success) return { success: false, error: NOT_YOURS };

  const { guildId } = parsed.data;
  try {
    if (!(await getServerOfUser(supabaseAdmin, auth.user.id, guildId))) throw new ActionError(NOT_YOURS);
    await run(guildId);
    revalidatePath(DISCORD_HOME, "layout");
    return { success: true };
  } catch (error) {
    return { success: false, error: toActionError(error, tag, failed, { guildId }) };
  }
}

/** Takes back the roles the bot gave and makes it leave. The settings stay for 30 days. */
export async function removeDiscordBot(input: ServerInput): Promise<DiscordActionResult> {
  return onOwnServer(
    input,
    "discord.remove-bot",
    "Couldn't take the bot out of your server. Try again in a minute, or kick it in Discord.",
    leaveDiscordServer,
  );
}

/** Makes the bot leave and deletes everything we saved about the server, with the files of its tickets. */
export async function deleteDiscordServerData(input: ServerInput): Promise<DiscordActionResult> {
  return onOwnServer(input, "discord.delete-data", "Couldn't delete everything. Try again in a minute.", async (guildId) => {
    // First: without its data the bot doesn't know what it is doing there.
    await leaveDiscordServer(guildId);
    // Somebody can add the bot again before we get here, another account too.
    if (!(await deleteDiscordServer(guildId, { onlyIfGone: true }))) {
      throw new ActionError("The bot was added to this server again while we were deleting, so we stopped. Reload the page to see how it stands.");
    }
  });
}
