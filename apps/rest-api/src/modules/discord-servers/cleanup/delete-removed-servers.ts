import { DiscordApi, DiscordErrorCode, DiscordForbiddenError, DiscordUnknownGuildError } from "@repo/discord-api";
import { reportError } from "@repo/sentry";
import { supabase } from "@repo/supabase";
import { serverTicketFilesPrefix } from "@repo/supabase/queries/accounts/discord-servers";
import { deleteServerData, listServersToDelete } from "@repo/supabase/queries/discord/servers/cleanup";
import { getServer } from "@repo/supabase/queries/discord/servers/servers";
import { env } from "@/env";
import { r2 } from "@/lib/r2";
import { eachApart } from "@/modules/discord-servers/each-apart";

/** How long the data of a server stays after the bot left it. */
const DELETE_AFTER_MS = 30 * 24 * 60 * 60_000;

/**
 * Deletes the ticket files and the data of servers the bot left 30 days ago.
 * Nothing goes while Discord hasn't said that the bot is out. Returns how many
 * servers were deleted.
 */
export async function deleteRemovedServers(signal: AbortSignal): Promise<number> {
  const removedBefore = new Date(Date.now() - DELETE_AFTER_MS);
  const servers = (await listServersToDelete(supabase, removedBefore)).filter((server) => server.guild_id !== env.DISCORD_GUILD_ID);
  if (servers.length === 0) return 0;
  const storage = r2;
  if (!storage) {
    // Only the rows know which files there are, so they wait for the storage.
    reportError(new Error("Storage isn't configured; data of removed Discord servers kept"), "discord-servers.cleanup-storage");
    return 0;
  }

  let deleted = 0;
  await eachApart(servers, (server) => server.guild_id, { context: "discord-servers.cleanup-delete", signal, inTurn: true }, async (server) => {
    const guildId = server.guild_id;
    if (await isBotIn(guildId)) throw new Error("The bot is in a server that it left according to our data; nothing deleted");
    // Somebody can have added the bot again since the list was made.
    const now = await getServer(supabase, guildId);
    if (!now?.removed_at || Date.parse(now.removed_at) >= removedBefore.getTime()) return;

    await storage.deletePrefix(serverTicketFilesPrefix(guildId));
    if (await deleteServerData(supabase, guildId, { onlyIfGone: true })) deleted += 1;
  });
  return deleted;
}

/** Throws when Discord can't say. */
async function isBotIn(guildId: string): Promise<boolean> {
  try {
    await new DiscordApi({ guildId }).guilds.getGuild();
    return true;
  } catch (error) {
    // The first for a server that no longer exists, the second for one the bot isn't in.
    if (error instanceof DiscordUnknownGuildError) return false;
    if (error instanceof DiscordForbiddenError && error.code === DiscordErrorCode.MissingAccess) return false;
    throw error;
  }
}
