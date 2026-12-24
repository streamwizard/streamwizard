import { upsertClips } from "@repo/supabase/queries/clips/clips";
import { getUserPreferencesByUserId } from "@repo/supabase/queries/users/user";
import { formatClipsForDB } from "@/modules/streams/clip-sync";
import type { LiveRound } from "@/modules/streams/live-round";

/**
 * Pages of 100 clips fetched per round. Each round only asks for clips created
 * since the previous pull (plus overlap), so one page is the normal case; the
 * cap keeps a runaway stream from turning a round into a full sync.
 */
const MAX_CLIP_PAGES_PER_ROUND = 5;

/**
 * How far the clip window reaches back before the previous pull. Twitch
 * indexes a new clip into Get Clips minutes after it is made, so a clip
 * created just before a pull may only show up on the next one.
 */
const CLIP_WINDOW_OVERLAP_MS = 15 * 60 * 1000;

/**
 * Upsert the clips created since the previous pull, so the dashboard and clip
 * widgets see new clips while live. There is no EventSub for clip creation.
 * The full sync on stream.offline stays the reconciliation pass: view counts
 * and vod_offset lag on Twitch for minutes after a clip is made, and this
 * never re-reads older clips. Writes straight to `clips`; `twitch_clip_syncs`
 * is left alone on purpose, since every status flip there posts a
 * clips.sync_* event to the Discord log channel.
 *
 * Helix returns clips by view count, not by age, so asking for the whole
 * stream every round would let the page cap drop exactly the newest clips.
 * The window therefore starts at the previous pull minus an overlap, and
 * only moves forward once every page of a pull has landed.
 */
export async function pullLiveClips(round: LiveRound): Promise<void> {
  const { stream, twitchApi, now } = round;
  const { broadcasterId, userId, streamId } = stream;

  // Same opt-out as the sync on stream.offline.
  const preferences = await getUserPreferencesByUserId(round.db, userId);
  if (!preferences?.sync_clips_on_end) return;

  const windowStart = clipWindowStart(round.streamStartedAt, stream.lastClipPullAt);

  let cursor: string | undefined;
  let total = 0;
  let page = 0;

  for (; page < MAX_CLIP_PAGES_PER_ROUND; page++) {
    const res = await twitchApi.clips.getClips({
      broadcaster_id: broadcasterId,
      started_at: windowStart.toISOString(),
      ended_at: now.toISOString(),
      first: 100,
      after: cursor,
    });

    if (!res.data.length) break;

    const rows = await formatClipsForDB(res.data, userId);
    await upsertClips(round.db, rows);
    total += res.data.length;

    cursor = res.pagination?.cursor;
    if (!cursor) break;
  }

  if (page === MAX_CLIP_PAGES_PER_ROUND && cursor) {
    console.warn(
      `[live-clips] Page cap hit for stream ${streamId}: ` +
        `${total} clips in window, rest left to the sync on stream.offline`,
    );
  }

  stream.lastClipPullAt = now;
  if (total > 0) console.log(`[live-clips] Upserted ${total} clips for ${broadcasterId}, stream ${streamId}`);
}

/**
 * Start of the clip window for a pull: the previous pull minus the overlap,
 * but never before the stream started.
 */
export function clipWindowStart(streamStartedAt: Date, lastClipPullAt: Date | null): Date {
  if (!lastClipPullAt) return streamStartedAt;
  const overlapped = new Date(lastClipPullAt.getTime() - CLIP_WINDOW_OVERLAP_MS);
  return overlapped > streamStartedAt ? overlapped : streamStartedAt;
}
