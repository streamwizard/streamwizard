import type { SupabaseClient } from "@supabase/supabase-js";
import { reportError } from "@repo/sentry";
import type { Database } from "../../types/supabase";
import { fetchAllPages } from "../../lib/fetch-all-pages";
import { getVodVideoIdByStreamId } from "./vods";
import { ACTIVITY_FEED_EVENT_TYPES } from "./activity-feed-types";

type DBClient = SupabaseClient<Database>;

/** These reads log and fall back to no rows, so one failed chart doesn't fail the page. */
async function allPagesOrEmpty<T>(label: string, read: () => Promise<T[]>): Promise<T[]> {
  try {
    return await read();
  } catch (error) {
    reportError(error, `stream-analytics: ${label}`);
    return [];
  }
}

export async function getLatestStreamForBroadcaster(client: DBClient, broadcasterId: string) {
  const { data, error } = await client
    .from("broadcaster_live_status")
    .select("stream_id, stream_started_at, stream_ended_at, title, category_name, category_id, broadcaster_id, is_live")
    .eq("broadcaster_id", broadcasterId)
    .not("stream_id", "is", null)
    .order("stream_started_at", { ascending: false })
    .limit(1)
    .maybeSingle();

  if (error) reportError(error, "stream-analytics: getLatestStreamForBroadcaster");
  return data ?? null;
}

/**
 * A channel's past streams, newest first. broadcaster_live_status only holds
 * the latest stream, so the history comes from vods: one row per stream, also
 * when Twitch kept no video.
 */
export async function getPastStreams(
  client: DBClient,
  broadcasterId: string,
  { excludeStreamId, limit }: { excludeStreamId?: string; limit: number },
): Promise<{ stream_id: string; started_at: string }[]> {
  let query = client
    .from("vods")
    .select("stream_id, started_at")
    .eq("broadcaster_id", broadcasterId)
    .not("stream_id", "is", null)
    .not("started_at", "is", null);
  if (excludeStreamId) query = query.neq("stream_id", excludeStreamId);

  const { data, error } = await query.order("started_at", { ascending: false }).limit(limit);
  if (error) reportError(error, "stream-analytics: getPastStreams");
  return (data ?? []).flatMap(({ stream_id, started_at }) => (stream_id && started_at ? [{ stream_id, started_at }] : []));
}

/** The stream's last viewer sample: its final title and category, and how long it ran. */
export async function getLastViewerSample(client: DBClient, streamId: string) {
  const { data, error } = await client
    .from("stream_viewer_counts")
    .select("offset_seconds, title, game_name")
    .eq("stream_id", streamId)
    .order("offset_seconds", { ascending: false })
    .limit(1)
    .maybeSingle();

  if (error) reportError(error, "stream-analytics: getLastViewerSample");
  return data ?? null;
}

export async function getActivityFeedEvents(client: DBClient, streamId: string, broadcasterId: string) {
  const { data, error } = await client
    .from("stream_events")
    .select("id, event_type, event_data, created_at, offset_seconds")
    .eq("stream_id", streamId)
    .eq("broadcaster_id", broadcasterId)
    .in("event_type", [...ACTIVITY_FEED_EVENT_TYPES])
    .order("created_at", { ascending: false })
    .limit(100);

  if (error) reportError(error, "stream-analytics: getActivityFeedEvents");
  return data ?? [];
}

export async function getBulkStreamPeakViewers(client: DBClient, streamIds: string[]) {
  if (streamIds.length === 0) return new Map<string, number>();

  const data = await allPagesOrEmpty("getBulkStreamPeakViewers", () =>
    fetchAllPages((from, to) =>
      client
        .from("stream_viewer_counts")
        .select("stream_id, viewer_count")
        .in("stream_id", streamIds)
        .order("id", { ascending: true })
        .range(from, to),
    ),
  );

  const peakByStream = new Map<string, number>();
  for (const row of data) {
    const current = peakByStream.get(row.stream_id) ?? 0;
    if (row.viewer_count > current) peakByStream.set(row.stream_id, row.viewer_count);
  }
  return peakByStream;
}

/** Every viewer sample of the stream, in stream order, paged past max_rows. */
export function getStreamViewerCounts(client: DBClient, streamId: string) {
  return allPagesOrEmpty("getStreamViewerCounts", () =>
    fetchAllPages((from, to) =>
      client
        .from("stream_viewer_counts")
        .select("offset_seconds, viewer_count, game_id, game_name, title")
        .eq("stream_id", streamId)
        .order("offset_seconds", { ascending: true })
        .order("id", { ascending: true })
        .range(from, to),
    ),
  );
}

export async function getBroadcasterProfile(client: DBClient) {
  const { data, error } = await client
    .from("integrations_twitch")
    .select("twitch_username, profile_image_url, broadcaster_type")
    .maybeSingle();

  if (error) reportError(error, "stream-analytics: getBroadcasterProfile");
  return data ?? null;
}

/** Every event of the stream, oldest first, paged past max_rows: the stats count them all. */
export function getStreamEvents(client: DBClient, streamId: string) {
  return allPagesOrEmpty("getStreamEvents", () =>
    fetchAllPages((from, to) =>
      client
        .from("stream_events")
        .select("event_type, event_data, offset_seconds")
        .eq("stream_id", streamId)
        .order("created_at", { ascending: true })
        .order("id", { ascending: true })
        .range(from, to),
    ),
  );
}

/** The stream's Twitch video id, or null without a VOD. Like the reads above, a failure reports and falls back to null. */
export function getStreamVideoId(client: DBClient, streamId: string): Promise<string | null> {
  return getVodVideoIdByStreamId(client, streamId).catch((error: unknown) => {
    reportError(error, "stream-analytics: getVodByStreamId");
    return null;
  });
}

export async function getClipsByVideoId(client: DBClient, videoId: string) {
  const { data, error } = await client
    .from("clips")
    .select(
      "twitch_clip_id, title, creator_name, url, thumbnail_url, view_count, duration, embed_url, vod_offset, broadcaster_id, created_at_twitch, is_featured"
    )
    .eq("video_id", videoId)
    .order("view_count", { ascending: false });

  if (error) reportError(error, "stream-analytics: getClipsByVideoId");
  return data ?? [];
}
