import { getVodVideoIdByStreamId, setVodVideoId } from "@repo/supabase/queries/stream/vods";
import type { LiveRound } from "@/modules/streams/live-round";
import { findVideoIdForStream } from "@/modules/streams/stream-video";

/**
 * How many rounds look for the stream's archive video when the row was created
 * without one. Helix lists the archive within minutes of go-live, so 30
 * minutes covers that; after the budget a VODs-off channel costs nothing
 * more, and stream.offline makes one last attempt.
 */
const MAX_VIDEO_ID_LOOKUPS = 6;

/** Attach the Twitch archive video to a stream row created without one. */
export async function attachLiveVideo(round: LiveRound): Promise<void> {
  const { stream, twitchApi } = round;
  const { broadcasterId, streamId } = stream;
  if (typeof stream.videoId === "string" || stream.videoLookups >= MAX_VIDEO_ID_LOOKUPS) return;

  // After a restart it isn't known whether the row already has one.
  if (stream.videoId === undefined) {
    stream.videoId = await getVodVideoIdByStreamId(round.db, streamId);
    if (stream.videoId) return;
  }

  stream.videoLookups++;
  const videoId = await findVideoIdForStream(twitchApi, broadcasterId, streamId);
  if (!videoId) {
    console.log(
      `[live-video] No archive video yet for ${broadcasterId}, stream ${streamId} ` +
        `(lookup ${stream.videoLookups}/${MAX_VIDEO_ID_LOOKUPS})`,
    );
    return;
  }

  await setVodVideoId(round.db, streamId, videoId);
  stream.videoId = videoId;
  console.log(`[live-video] Attached video ${videoId} to stream ${streamId} for ${broadcasterId}`);
}
