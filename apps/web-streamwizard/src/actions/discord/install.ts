"use server";

import type { z } from "zod";
import { supabaseAdmin } from "@repo/supabase/next/admin";
import { getServerOfUser } from "@repo/supabase/queries/discord/servers/servers";
import { DISCORD_SERVER_SWITCHES, getServerSettings, switchColumn } from "@repo/supabase/queries/discord/servers/settings";
import { ActionError, toActionError } from "@/lib/action-error";
import { tryAuthContext } from "@/lib/auth";
import { DISCORD_RESULTS } from "@/lib/discord/results";
import { SIGNED_OUT } from "@/lib/workflows/new-workflow";
import { discordInstallSchema } from "@/schemas/discord";
import { type DiscordActionResult, NOT_YOURS } from "@/server/discord/servers/action";
import { startInstall, whyNotInstall } from "@/server/discord/servers/install";

const FAILED = "Couldn't open Discord for you. Try again in a minute.";

/**
 * The address at Discord to add the bot: to a new server, or once more to one
 * of theirs so it gets every permission it needs there. For the last one the
 * state of the server doesn't matter, since adding the bot again is what brings
 * a server back.
 */
export async function startDiscordInstall(input: z.input<typeof discordInstallSchema>): Promise<DiscordActionResult<{ url: string }>> {
  const auth = await tryAuthContext();
  if (!auth) return { success: false, error: SIGNED_OUT };
  const parsed = discordInstallSchema.safeParse(input);
  if (!parsed.success) return { success: false, error: FAILED };
  const { guildId, feature } = parsed.data;

  try {
    if (guildId && !(await getServerOfUser(supabaseAdmin, auth.user.id, guildId))) throw new ActionError(NOT_YOURS);
    const why = await whyNotInstall({ userId: auth.user.id, supabase: auth.supabase }, guildId ?? null);
    if (why) throw new ActionError(DISCORD_RESULTS[why].text);

    const settings = guildId ? await getServerSettings(supabaseAdmin, guildId) : null;
    const inUse = DISCORD_SERVER_SWITCHES.filter((name) => name === feature || settings?.[switchColumn(name)]);
    return { success: true, url: await startInstall(auth.user.id, { guildId, feature, features: inUse }) };
  } catch (error) {
    return { success: false, error: toActionError(error, "discord.install", FAILED) };
  }
}
