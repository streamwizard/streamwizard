import "server-only";

import { supabaseAdmin } from "@repo/supabase/next/admin";
import { serverTicketFilesPrefix } from "@repo/supabase/queries/accounts/discord-servers";
import { deleteServerData } from "@repo/supabase/queries/discord/servers/cleanup";
import { getAssetsStorage } from "@/lib/media/assets-storage";

/**
 * Deletes everything we saved about a server: the files of its tickets first,
 * because after the rows nothing knows them any more. With `onlyIfGone` a
 * server that came back in the meantime keeps its rows: false.
 */
export async function deleteDiscordServer(guildId: string, options: { onlyIfGone?: boolean } = {}): Promise<boolean> {
  const storage = getAssetsStorage();
  if (!storage) throw new Error("Storage isn't configured, so the files of a server's tickets can't be deleted");
  await storage.deletePrefix(serverTicketFilesPrefix(guildId));
  return deleteServerData(supabaseAdmin, guildId, options);
}
