import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "../../types/supabase";


type DBClient = SupabaseClient<Database>;

export async function getStreamData(client: DBClient, videoId: string) {
  const { data, error } = await client.rpc("get_stream_data", { p_video_id: videoId });
  if (error) throw error;
  const result = data as { stream_events: unknown[]; clips: unknown[] };
  return { events: result.stream_events ?? [], clips: result.clips ?? [] };
}

export async function getCurrentStreamDetails(client: DBClient, broadcasterId: string): Promise<string | null> {
  const { data, error } = await client
    .from("broadcaster_live_status")
    .select("is_live, stream_id")
    .eq("broadcaster_id", broadcasterId)
    .single();

  if (error || !data?.is_live) return null;
  return data.stream_id;
}

/**
 * Create the per-stream row. Keyed on stream_id so a re-fired stream.online is
 * a no-op and never nulls a video_id that a later backfill already filled in.
 */
export async function upsertVod(client: DBClient, vod: Database["public"]["Tables"]["vods"]["Insert"]) {
  const { error } = await client.from("vods").upsert(vod, { onConflict: "stream_id", ignoreDuplicates: true });
  if (error) throw error;
}

/**
 * Fill in the Twitch video id for a stream that was created without one.
 * Fill-only: an existing video_id is never overwritten. Returns whether a row
 * was updated.
 */
export async function setVodVideoId(client: DBClient, streamId: string, videoId: string): Promise<boolean> {
  const { data, error } = await client
    .from("vods")
    .update({ video_id: videoId })
    .eq("stream_id", streamId)
    .is("video_id", null)
    .select("id");
  if (error) throw error;
  return (data ?? []).length > 0;
}

export async function getVodVideoIdByStreamId(client: DBClient, streamId: string): Promise<string | null> {
  const { data, error } = await client.from("vods").select("video_id").eq("stream_id", streamId).maybeSingle();
  if (error) throw error;
  return data?.video_id ?? null;
}

export async function getVodsByVideoIds(client: DBClient, videoIds: string[]) {
  if (!videoIds.length) return new Set<string>();
  const { data, error } = await client.from("vods").select("video_id").in("video_id", videoIds);
  if (error) throw error;
  return new Set((data ?? []).flatMap((v) => (v.video_id ? [v.video_id] : [])));
}
