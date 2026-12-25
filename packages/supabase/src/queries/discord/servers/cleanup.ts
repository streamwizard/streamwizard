import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "../../../types/supabase";
import { fetchAllPages } from "../../../lib/fetch-all-pages";
import { readByIds } from "../../../lib/read-by-ids";
import { type DiscordServer, listActiveServerIds, restartServer } from "./servers";

type DBClient = SupabaseClient<Database>;

// The end of a streamer's server: first it may not start anything any more
// (ended_at), later the bot leaves (removed_at), and last the data goes.

/**
 * Keeps ended_at right: set on servers that may no longer start things, and
 * taken off the ones that may again, which then post from now on. Returns the
 * ids of both.
 */
export async function syncEndedServers(client: DBClient): Promise<{ ended: string[]; returned: string[] }> {
  const [open, active] = await Promise.all([
    fetchAllPages((from, to) =>
      client.from("discord_servers").select("guild_id, ended_at").is("removed_at", null).order("guild_id").range(from, to),
    ),
    listActiveServerIds(client),
  ]);
  const ended = open.filter((server) => !active.has(server.guild_id) && !server.ended_at).map((server) => server.guild_id);
  const returned = open.filter((server) => active.has(server.guild_id) && server.ended_at).map((server) => server.guild_id);

  await readByIds(ended, (ids) =>
    client
      .from("discord_servers")
      .update({ ended_at: new Date().toISOString() })
      .in("guild_id", ids)
      .is("ended_at", null)
      .select("guild_id"),
  );
  for (const guildId of returned) await restartServer(client, guildId);
  return { ended, returned };
}

/** Servers the bot is still in that ended before `endedBefore` and still may not start anything: the bot can leave. */
export async function listServersToLeave(client: DBClient, endedBefore: Date): Promise<DiscordServer[]> {
  const [servers, active] = await Promise.all([
    fetchAllPages((from, to) =>
      client
        .from("discord_servers")
        .select("*")
        .is("removed_at", null)
        .lt("ended_at", endedBefore.toISOString())
        .order("guild_id")
        .range(from, to),
    ),
    listActiveServerIds(client),
  ]);
  return servers.filter((server) => !active.has(server.guild_id));
}

/**
 * Servers the bot left before `removedBefore`. Ask Discord whether it really
 * is out, delete the ticket files, then deleteServerData() with onlyIfGone.
 */
export async function listServersToDelete(client: DBClient, removedBefore: Date): Promise<DiscordServer[]> {
  return fetchAllPages((from, to) =>
    client
      .from("discord_servers")
      .select("*")
      .lt("removed_at", removedBefore.toISOString())
      .order("guild_id")
      .range(from, to),
  );
}

/**
 * Deletes every row about a streamer's server, the server itself last. Delete
 * its ticket files first (serverTicketFilesPrefix): after this nothing knows
 * them. With `onlyIfGone` nothing happens to a server that came back since you
 * looked: false. Throws for a server that isn't a streamer's.
 */
export async function deleteServerData(
  client: DBClient,
  guildId: string,
  { onlyIfGone = false }: { onlyIfGone?: boolean } = {},
): Promise<boolean> {
  const { data, error } = await client.rpc("delete_discord_server_data", {
    p_guild_id: guildId,
    p_only_if_gone: onlyIfGone,
  });
  if (error) throw error;
  return data;
}
