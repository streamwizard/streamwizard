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

/** PostgREST returns at most 1000 rows per request. */
const LIVE_PAGE_SIZE = 1000;

/**
 * Every broadcaster the table still marks live, with the stream id the
 * online handler stamped, paged past the row cap. Used to rebuild in-memory
 * pollers after a restart and by the worker's resync.
 */
export async function getLiveBroadcasters(
  client: DBClient,
  pageSize = LIVE_PAGE_SIZE
): Promise<{ broadcaster_id: string; stream_id: string }[]> {
  const rows: { broadcaster_id: string; stream_id: string }[] = [];
  for (let from = 0; ; from += pageSize) {
    const { data, error } = await client
      .from("broadcaster_live_status")
      .select("broadcaster_id, stream_id")
      .eq("is_live", true)
      .not("stream_id", "is", null)
      .order("broadcaster_id")
      .range(from, from + pageSize - 1);
    if (error) throw error;
    for (const row of data ?? []) {
      if (row.stream_id) rows.push({ broadcaster_id: row.broadcaster_id, stream_id: row.stream_id });
    }
    if ((data ?? []).length < pageSize) return rows;
  }
}
