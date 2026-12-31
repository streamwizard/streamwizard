import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database, Json } from "../../types/supabase";
import { fetchAllPages, POSTGREST_MAX_ROWS } from "../../lib/fetch-all-pages";

type DBClient = SupabaseClient<Database>;

type LiveStatusInsert = Database["public"]["Tables"]["broadcaster_live_status"]["Insert"];

export async function upsertBroadcasterLiveStatus(client: DBClient, data: LiveStatusInsert) {
  const { error } = await client
    .from("broadcaster_live_status")
    .upsert(data, { onConflict: "broadcaster_id" });
  if (error) throw error;
}

/**
 * Clears the live flag and records when the stream ended. Only touches a row
 * that is still live, and with `streamId` only while it names that stream, so
 * a second call keeps the first end time and never ends a newer stream.
 * Returns whether it changed the row.
 */
export async function markBroadcasterOffline(
  client: DBClient,
  broadcasterId: string,
  endedAt: Date,
  streamId?: string,
): Promise<boolean> {
  const live = client
    .from("broadcaster_live_status")
    .update({ is_live: false, stream_ended_at: endedAt.toISOString() })
    .eq("broadcaster_id", broadcasterId)
    .eq("is_live", true);
  const { data, error } = await (streamId ? live.eq("stream_id", streamId) : live).select("broadcaster_id");
  if (error) throw error;
  return data.length > 0;
}

/** The stream the row marks live, or null when the channel isn't live. Throws on a failed read. */
export async function getLiveStream(
  client: DBClient,
  broadcasterId: string,
): Promise<{ streamId: string | null; startedAt: Date | null } | null> {
  const { data, error } = await client
    .from("broadcaster_live_status")
    .select("stream_id, stream_started_at")
    .eq("broadcaster_id", broadcasterId)
    .eq("is_live", true)
    .maybeSingle();
  if (error) throw error;
  if (!data) return null;
  return { streamId: data.stream_id, startedAt: data.stream_started_at ? new Date(data.stream_started_at) : null };
}

/** When the user's channel went live, or null when it isn't live. `startedAt` is null when that isn't known. Throws on a failed read. */
export async function getLiveStreamOfUser(client: DBClient, userId: string): Promise<{ startedAt: Date | null } | null> {
  const { data, error } = await client
    .from("broadcaster_live_status")
    .select("stream_started_at, integrations_twitch!inner(user_id)")
    .eq("integrations_twitch.user_id", userId)
    .eq("is_live", true)
    .maybeSingle();
  if (error) throw error;
  if (!data) return null;
  return { startedAt: data.stream_started_at ? new Date(data.stream_started_at) : null };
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
 * online handler stamped and the user whose channel it is. Used to rebuild
 * in-memory pollers after a restart.
 */
export async function getLiveBroadcasters(
  client: DBClient
): Promise<{ broadcaster_id: string; stream_id: string; user_id: string }[]> {
  // Each page starts after the last channel of the one before, not at an offset:
  // a stream that ends between two pages would shift the rest and hide one.
  let lastId = "";
  const rows = await fetchAllPages(async () => {
    const { data, error } = await client
      .from("broadcaster_live_status")
      .select("broadcaster_id, stream_id, integrations_twitch!inner(user_id)")
      .eq("is_live", true)
      .not("stream_id", "is", null)
      .gt("broadcaster_id", lastId)
      .order("broadcaster_id")
      .limit(POSTGREST_MAX_ROWS);
    lastId = data?.at(-1)?.broadcaster_id ?? lastId;
    return { data, error };
  });
  return rows.flatMap((row) =>
    row.stream_id ? [{ broadcaster_id: row.broadcaster_id, stream_id: row.stream_id, user_id: row.integrations_twitch.user_id }] : []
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

/** Drops what was kept for this channel until `endedAt`: that stream is over. */
export async function dropPendingOnline(client: DBClient, broadcasterId: string, endedAt: Date): Promise<void> {
  const { error } = await client
    .from("broadcaster_live_status")
    .update({ pending_online_event: null, pending_online_at: null })
    .eq("broadcaster_id", broadcasterId)
    .lte("pending_online_at", endedAt.toISOString());
  if (error) throw error;
}

/** The kept events that came in after `since`, and with `before` up to then, each with the user whose channel it is for. */
export async function listPendingOnline(client: DBClient, since: Date, before?: Date): Promise<{ event: Json; userId: string }[]> {
  const kept = client
    .from("broadcaster_live_status")
    .select("pending_online_event, integrations_twitch!inner(user_id)")
    .not("pending_online_event", "is", null)
    .gte("pending_online_at", since.toISOString());
  const { data, error } = await (before ? kept.lt("pending_online_at", before.toISOString()) : kept);
  if (error) throw error;
  return (data ?? []).flatMap((row) =>
    row.pending_online_event ? [{ event: row.pending_online_event, userId: row.integrations_twitch.user_id }] : []
  );
}
