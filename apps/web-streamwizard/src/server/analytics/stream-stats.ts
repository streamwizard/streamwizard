import "server-only";

import { cache } from "react";
import { createClient } from "@repo/supabase/next/server";
import {
  getStreamViewerCounts,
  getStreamEvents,
  getPastStreams,
} from "@repo/supabase/queries/stream/analytics";
import { orNull } from "@/lib/or-null";
import { SUB_EVENT_TYPES } from "@/lib/stream-events/stream-events";

export interface StreamStatValues {
  peakViewers: number;
  avgViewers: number;
  durationSeconds: number | null;
  follows: number;
  subs: number;
  adTimeSeconds: number;
}

export interface StatsRowData {
  current: StreamStatValues;
  previous: StreamStatValues | null;
}


// Fetches viewer counts and events for a stream, then derives peak/avg viewers, follow/sub counts, and duration.
async function computeStats(
  supabase: Awaited<ReturnType<typeof createClient>>,
  streamId: string,
  startedAt: string | null,
  endedAt: string | null
): Promise<StreamStatValues> {
  const [viewerRows, eventRows] = await Promise.all([
    getStreamViewerCounts(supabase, streamId),
    getStreamEvents(supabase, streamId),
  ]);

  const peakViewers = viewerRows.length ? Math.max(...viewerRows.map((r) => r.viewer_count)) : 0;
  const avgViewers = viewerRows.length
    ? Math.round(viewerRows.reduce((s, r) => s + r.viewer_count, 0) / viewerRows.length)
    : 0;
  const follows = eventRows.filter((e) => e.event_type === "channel.follow").length;
  const subs = eventRows.filter((e) => (SUB_EVENT_TYPES as readonly string[]).includes(e.event_type)).length;

  const adTimeSeconds = eventRows
    .filter((e) => e.event_type === "channel.ad_break_begin" || e.event_type === "channel.ad_break.begin")
    .reduce((sum, e) => {
      const data = e.event_data as Record<string, unknown> | null;
      const dur = typeof data?.duration_seconds === "number" ? data.duration_seconds : 0;
      return sum + dur;
    }, 0);

  // Up to the end time when there is one for this stream, else to the last
  // viewer sample, which also covers a stream that is still live.
  const wholeStream =
    startedAt && endedAt ? Math.floor((new Date(endedAt).getTime() - new Date(startedAt).getTime()) / 1000) : 0;
  const durationSeconds = wholeStream > 0 ? wholeStream : (viewerRows.at(-1)?.offset_seconds ?? null);

  return { peakViewers, avgViewers, durationSeconds, follows, subs, adTimeSeconds };
}

export const getStatsRowData = cache(
  async (
    streamId: string,
    broadcasterId: string,
    startedAt: string | null,
    endedAt: string | null
  ): Promise<StatsRowData> => {
    const supabase = await createClient();

    const statsOfPrevious = async () => {
      const [prevStream] = await getPastStreams(supabase, broadcasterId, { excludeStreamId: streamId, limit: 1 });
      return prevStream ? computeStats(supabase, prevStream.stream_id, prevStream.started_at, null) : null;
    };
    // The comparison is an extra: this stream's own numbers also show without it.
    const [current, previous] = await Promise.all([
      computeStats(supabase, streamId, startedAt, endedAt),
      orNull(statsOfPrevious(), "dashboard.previous-stream-stats"),
    ]);

    return { current, previous };
  }
);
