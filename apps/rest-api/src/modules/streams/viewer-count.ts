import { insertViewerCount } from "@repo/supabase/queries/stream/viewer-counts";
import type { Stream } from "@repo/types/helix";
import type { LiveRound } from "@/modules/streams/live-round";

/** Store how many people are watching now, with the title and category of this moment. */
export async function recordViewerCount(round: LiveRound, live: Stream): Promise<void> {
  const { broadcasterId, streamId } = round.stream;
  const offsetSeconds = Math.floor((round.now.getTime() - round.streamStartedAt.getTime()) / 1000);

  await insertViewerCount(round.db, {
    stream_id: streamId,
    broadcaster_id: broadcasterId,
    viewer_count: live.viewer_count,
    game_id: live.game_id || null,
    game_name: live.game_name || null,
    title: live.title || null,
    offset_seconds: offsetSeconds,
    recorded_at: round.now.toISOString(),
  });

  console.log(
    `[viewer-count] Recorded ${live.viewer_count} viewers for ${broadcasterId} ` +
      `at offset ${Math.floor(offsetSeconds / 60)}m ${offsetSeconds % 60}s`,
  );
}
