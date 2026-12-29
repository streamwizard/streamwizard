import { trackServer } from "@repo/posthog/server";
import { supabase } from "@repo/supabase";
import { getVodVideoIdByStreamId, setVodVideoId } from "@repo/supabase/queries/stream/vods";
import { getUserPreferencesByUserId } from "@repo/supabase/queries/users/user";
import type { TwitchApi } from "@repo/twitch-api";
import { backgroundWork } from "@/lib/background-work";
import { setStreamUserState } from "@/lib/user-state";
import { endGoLive } from "@/modules/discord-live/posts";
import { revokeLiveRole } from "@/modules/discord-live/role";
import { discordServersOnStreamEnd } from "@/modules/discord-servers/stream-events";
import { bestEffort } from "@/modules/streams/best-effort";
import { syncTwitch } from "@/modules/streams/clip-sync";
import { findVideoIdForStream } from "@/modules/streams/stream-video";
import { streamWentOffline } from "@/modules/workflows/intake";

export interface EndedStream {
  broadcasterId: string;
  /** The StreamWizard user whose channel it is. */
  userId: string;
  /** Null when the live row no longer named the stream. */
  streamId: string | null;
  endedAt: Date;
}

/**
 * Everything that follows from a stream being over, once its live status is
 * cleared: user state, the Discord post and role, the "I go offline"
 * workflows, the archive video and the full clip sync. Run by stream.offline,
 * and by the live stream watcher when that event never came or failed.
 */
export async function finishStream({ broadcasterId, userId, streamId, endedAt }: EndedStream, twitchApi: TwitchApi): Promise<void> {
  // Flip the go-live post in Discord to "ended" and take the live role away.
  // Both key on this broadcaster's rows and nothing below waits on them, but
  // a shutdown does.
  backgroundWork.run("eventsub.stream-offline.discord-live", endGoLive(broadcasterId, endedAt.toISOString()), { userId });
  backgroundWork.run("eventsub.stream-offline.discord-live-role", revokeLiveRole(broadcasterId), { userId });
  // The same in the Discord servers of streamers.
  discordServersOnStreamEnd({ broadcasterId, userId, streamId, endedAt });
  // The streamer's "I go offline" workflows. Only a shutdown waits on it.
  backgroundWork.run("eventsub.stream-offline.workflows", streamWentOffline(userId, broadcasterId, streamId, endedAt), { userId });

  await setStreamUserState(userId, null, endedAt);

  // Last chance to attach the archive video to the stream row. The watcher
  // gives up after a while; this runs before the clip sync below so clips
  // link to the video when it exists. Best-effort: the stream is tracked
  // either way.
  if (streamId) {
    await bestEffort("eventsub.stream-offline.video-id", userId, () => attachArchiveVideo(broadcasterId, streamId, twitchApi), {
      streamId,
    });
  }

  await syncClipsAtStreamEnd(userId, twitchApi);
}

async function attachArchiveVideo(broadcasterId: string, streamId: string, twitchApi: TwitchApi): Promise<void> {
  if (await getVodVideoIdByStreamId(supabase, streamId)) return;

  const videoId = await findVideoIdForStream(twitchApi, broadcasterId, streamId);
  if (videoId) {
    await setVodVideoId(supabase, streamId, videoId);
  } else {
    console.warn(`[stream.offline] Stream ${streamId} ended without an archive video (VODs off?)`);
  }
}

async function syncClipsAtStreamEnd(userId: string, twitchApi: TwitchApi): Promise<void> {
  // check the user preferences if they want to sync twitch clips when the stream goes offline
  const preferences = await getUserPreferencesByUserId(supabase, userId);

  if (!preferences) throw new Error("Preferences not found");

  if (!preferences.sync_clips_on_end) return;

  // Use the reusable syncTwitch function
  const synced = await syncTwitch(userId, twitchApi);
  // No browser is behind this one, so PostHog files it under "Automation";
  // charts on it must not use the bot filter. An account milestone, so it
  // builds the person profile; the email is set by the web app's sign-in.
  const skipped = !synced || "skipped" in synced;
  trackServer(
    userId,
    "clips_synced",
    {
      trigger: "stream_end",
      skipped,
      ...(synced && "clipsCount" in synced ? { new_clip_count: synced.clipsCount } : {}),
    },
    { person: skipped ? {} : { reached: "clips_synced" } },
  );
}
