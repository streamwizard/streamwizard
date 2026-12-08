import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "../../types/supabase";

type DBClient = SupabaseClient<Database>;

type LiveStatusInsert = Database["public"]["Tables"]["broadcaster_live_status"]["Insert"];

export async function upsertBroadcasterLiveStatus(client: DBClient, data: LiveStatusInsert) {
  const { error } = await client
    .from("broadcaster_live_status")
    .upsert(data, { onConflict: "broadcaster_id" });
  if (error) throw error;
}

export async function getLiveStreamIdByBroadcasterId(
  client: DBClient,
  broadcasterId: string
): Promise<string | null> {
  const { data } = await client
    .from("broadcaster_live_status")
    .select("stream_id")
    .eq("broadcaster_id", broadcasterId)
    .eq("is_live", true)
    .maybeSingle();
  return data?.stream_id ?? null;
}

/** Rows asked for per request; PostgREST's max_rows may cap it lower. */
const LIVE_PAGE_SIZE = 1000;

/**
 * Every broadcaster the table still marks live, with the stream id the
 * online handler stamped. Keyset-paged on broadcaster_id until an empty page,
 * so a server row cap below pageSize can't truncate it. Used to rebuild
 * in-memory pollers after a restart and by the worker's resync.
 */
export async function getLiveBroadcasters(
  client: DBClient,
  pageSize = LIVE_PAGE_SIZE
): Promise<{ broadcaster_id: string; stream_id: string }[]> {
  const rows: { broadcaster_id: string; stream_id: string }[] = [];
  let last: string | null = null;
  for (;;) {
    let query = client
      .from("broadcaster_live_status")
      .select("broadcaster_id, stream_id")
      .eq("is_live", true)
      .not("stream_id", "is", null);
    if (last !== null) query = query.gt("broadcaster_id", last);
    const { data, error } = await query.order("broadcaster_id").limit(pageSize);
    if (error) throw error;
    if (!data?.length) return rows;
    for (const row of data) {
      if (row.stream_id) rows.push({ broadcaster_id: row.broadcaster_id, stream_id: row.stream_id });
    }
    last = data[data.length - 1]!.broadcaster_id;
  }
}
