import { RECAP_CLIPS_MAX, type RecapClip } from "@repo/discord-message/recap";
import { reportError } from "@repo/sentry";
import { supabase } from "@repo/supabase";
import { getRecentClipsByBroadcaster } from "@repo/supabase/queries/clips/clips";
import { askTwitchForClips } from "@/modules/discord-servers/clips/twitch-clips";

/** The newest clips of the channel that are read. The recap comes soon after the stream, so these are the stream's. */
const NEWEST_CLIPS = 1000;
/** How many of the best ones Twitch is asked about, which fits in one request. */
const CLIPS_TO_CHECK = 100;

/**
 * The most watched clips made from the start of the stream until its recap was
 * due. The ones made right after the end are nearly always about this stream too.
 */
export async function findTopClips(
  { broadcasterId, userId }: { broadcasterId: string; userId: string },
  { from, until }: { from: string; until: string },
): Promise<RecapClip[]> {
  const { data, error } = await getRecentClipsByBroadcaster(supabase, broadcasterId, NEWEST_CLIPS);
  if (error) throw error;
  const [start, end] = [Date.parse(from), Date.parse(until)];
  const made = data
    .filter((clip) => Date.parse(clip.created_at_twitch) >= start && Date.parse(clip.created_at_twitch) <= end)
    .sort((a, b) => (b.view_count ?? 0) - (a.view_count ?? 0))
    .slice(0, CLIPS_TO_CHECK);

  // A fresh clip is saved with hardly any views, and a bad one is often deleted
  // right away. Without an answer our own list is still right enough.
  const atTwitch = await askTwitchForClips(made, userId).catch((error: unknown) => {
    reportError(error, "discord-servers.recap-clips", { userId });
    return null;
  });
  return made
    .filter((clip) => !atTwitch?.deleted.has(clip.twitch_clip_id))
    .map((clip) => ({
      id: clip.twitch_clip_id,
      title: clip.title,
      creator: clip.creator_name,
      views: atTwitch?.there.get(clip.twitch_clip_id)?.view_count ?? clip.view_count,
    }))
    .sort((a, b) => (b.views ?? 0) - (a.views ?? 0))
    .slice(0, RECAP_CLIPS_MAX);
}
