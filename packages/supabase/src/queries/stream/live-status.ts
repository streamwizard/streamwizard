import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database, Json } from "../../types/supabase";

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

/** Whether a channel is live now. Throws when that can't be read, so "we don't know" is never taken for "no". */
export async function isBroadcasterLive(client: DBClient, broadcasterId: string): Promise<boolean> {
  const { data, error } = await client
    .from("broadcaster_live_status")
    .select("is_live")
    .eq("broadcaster_id", broadcasterId)
    .maybeSingle();
  if (error) throw error;
  return data?.is_live ?? false;
}

/**
 * Every broadcaster the table still marks live, with the stream id the
 * online handler stamped. Used to rebuild in-memory pollers after a restart.
 */
export async function getLiveBroadcasters(
  client: DBClient
): Promise<{ broadcaster_id: string; stream_id: string }[]> {
  const { data, error } = await client
    .from("broadcaster_live_status")
    .select("broadcaster_id, stream_id")
    .eq("is_live", true)
    .not("stream_id", "is", null);
  if (error) throw error;
  return (data ?? []).flatMap((row) =>
    row.stream_id ? [{ broadcaster_id: row.broadcaster_id, stream_id: row.stream_id }] : []
  );
}

/** Keeps a stream.online event until it is handled, so a restart meanwhile doesn't lose it. */
export async function keepPendingOnline(client: DBClient, broadcaster: { id: string; name: string }, event: Json): Promise<void> {
  await upsertBroadcasterLiveStatus(client, {
    broadcaster_id: broadcaster.id,
    broadcaster_name: broadcaster.name,
    pending_online_event: event,
    pending_online_at: new Date().toISOString(),
  });
}

/** Takes the kept event of this stream. True for one caller only: that one handles it. */
export async function takePendingOnline(client: DBClient, broadcasterId: string, streamId: string): Promise<boolean> {
  const { data, error } = await client
    .from("broadcaster_live_status")
    .update({ pending_online_event: null, pending_online_at: null })
    .eq("broadcaster_id", broadcasterId)
    .eq("pending_online_event->>id", streamId)
    .select("broadcaster_id");
  if (error) throw error;
  return (data ?? []).length > 0;
}

/** Drops whatever is kept for this channel: its stream ended. */
export async function dropPendingOnline(client: DBClient, broadcasterId: string): Promise<void> {
  const { error } = await client
    .from("broadcaster_live_status")
    .update({ pending_online_event: null, pending_online_at: null })
    .eq("broadcaster_id", broadcasterId)
    .not("pending_online_event", "is", null);
  if (error) throw error;
}

/** The kept events that came in after `since`. */
export async function listPendingOnline(client: DBClient, since: Date): Promise<Json[]> {
  const { data, error } = await client
    .from("broadcaster_live_status")
    .select("pending_online_event")
    .not("pending_online_event", "is", null)
    .gte("pending_online_at", since.toISOString());
  if (error) throw error;
  return (data ?? []).flatMap((row) => (row.pending_online_event ? [row.pending_online_event] : []));
}
