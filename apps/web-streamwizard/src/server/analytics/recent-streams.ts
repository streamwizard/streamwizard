import "server-only";

import { cache } from "react";
import { createClient } from "@repo/supabase/next/server";
import {
  getBulkStreamPeakViewers,
  getLastViewerSample,
  getPastStreams,
} from "@repo/supabase/queries/stream/analytics";
import type { RecentStream } from "@/types/stream-analytics";

export const getRecentStreamsData = cache(
  async (broadcasterId: string, excludeStreamId?: string): Promise<RecentStream[]> => {
    const supabase = await createClient();

    const streams = await getPastStreams(supabase, broadcasterId, { excludeStreamId, limit: 5 });

    const [peakViewers, lastSamples] = await Promise.all([
      getBulkStreamPeakViewers(supabase, streams.map((s) => s.stream_id)),
      Promise.all(streams.map((s) => getLastViewerSample(supabase, s.stream_id))),
    ]);

    return streams.map((stream, i) => ({
      streamId: stream.stream_id,
      title: lastSamples[i]?.title ?? null,
      categoryName: lastSamples[i]?.game_name ?? null,
      startedAt: stream.started_at,
      durationSeconds: lastSamples[i]?.offset_seconds ?? null,
      peakViewers: peakViewers.get(stream.stream_id) ?? 0,
    }));
  }
);
