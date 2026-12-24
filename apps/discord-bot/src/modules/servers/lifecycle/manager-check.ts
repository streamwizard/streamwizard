import type { Guild } from "discord.js";
import { DiscordApi, DiscordMemberNotFoundError } from "@repo/discord-api";
import { DiscordPermission, hasPermission } from "@repo/discord-api/permissions";
import { supabase } from "@repo/supabase";
import { getServer, setAccessLost, type DiscordServer } from "@repo/supabase/queries/discord/servers/servers";
import { env } from "@/lib/env";
import { serialized } from "@/lib/serialized";
import { dropServerAccess, readServerAccess } from "../access";
import { syncServer } from "../sync-server";

// A server is a streamer's for as long as the Discord account that added the
// bot may manage it. When it no longer may, nothing new starts there.

/**
 * Whether the account that added the bot may still manage the server, asked
 * from Discord. Without one (that person deleted their account) it's a no. No
 * answer from Discord throws: that is never a no.
 */
export async function adderMayManage(server: DiscordServer): Promise<boolean> {
  const addedBy: string | null = server.added_by_discord_user_id;
  if (addedBy === null) return false;

  const discord = new DiscordApi({ guildId: server.guild_id, botToken: env.DISCORD_BOT_TOKEN });
  try {
    if (hasPermission(await discord.members.getPermissions(addedBy), DiscordPermission.ManageGuild)) return true;
  } catch (error) {
    if (error instanceof DiscordMemberNotFoundError) return false;
    throw error;
  }
  // Discord counts somebody's roles there, and an owner may do everything without any.
  return (await discord.guilds.getGuild()).owner_id === addedBy;
}

/**
 * Asks Discord and saves the answer when it changed. Throws when Discord or the
 * database couldn't be asked, and changes nothing then. One at a time for each
 * server, so a slow old answer is never saved over a newer one.
 */
export function checkManager(guild: Guild): Promise<void> {
  return serialized(`manager:${guild.id}`, async () => {
    const server = await getServer(supabase, guild.id);
    if (!server || server.removed_at) return;

    const lost = !(await adderMayManage(server));
    if (!(await setAccessLost(supabase, guild.id, lost))) return;
    dropServerAccess(guild.id);
    await syncServer(guild);
  });
}

/** After a member changed or left. Only matters for the account that added the bot. */
export async function checkManagerAfterMemberChange(guild: Guild, discordUserId: string): Promise<void> {
  const access = await readServerAccess(guild.id);
  if (!access || access.kind === "own" || access.kind === "none") return;
  if (access.server.server.added_by_discord_user_id === discordUserId) await checkManager(guild);
}

/** After a role or the owner changed. */
export async function checkManagerAfterServerChange(guild: Guild): Promise<void> {
  const access = await readServerAccess(guild.id);
  if (access?.kind === "active" || access?.kind === "ended") await checkManager(guild);
}
