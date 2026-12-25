import "server-only";

import { supabaseAdmin } from "@repo/supabase/next/admin";
import { serverTicketFilesPrefix } from "@repo/supabase/queries/accounts/discord-servers";
import { deleteServerData } from "@repo/supabase/queries/discord/servers/cleanup";
import { getAssetsStorage } from "@/lib/media/assets-storage";

/** Deletes the files of a server's tickets. Do it before the rows, because nothing knows the files after that. */
export async function deleteTicketFiles(guildId: string): Promise<void> {
  const storage = getAssetsStorage();
  if (!storage) throw new Error("Storage isn't configured, so the files of a server's tickets can't be deleted");
  await storage.deletePrefix(serverTicketFilesPrefix(guildId));
}

/**
 * Deletes everything we saved about a server. With `onlyIfGone` a server that
 * came back in the meantime keeps its rows: false.
 */
export async function deleteDiscordServer(guildId: string, options: { onlyIfGone?: boolean } = {}): Promise<boolean> {
  await deleteTicketFiles(guildId);
  return deleteServerData(supabaseAdmin, guildId, options);
}
