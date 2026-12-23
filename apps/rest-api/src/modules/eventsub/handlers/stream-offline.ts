import { trackServer } from "@repo/posthog/server";
import { reportBroadcasterError } from "@repo/supabase/queries/users/broadcaster-error";
import { supabase } from "@repo/supabase";
import { upsertBroadcasterLiveStatus } from "@repo/supabase/queries/stream/live-status";
import { getCurrentStreamDetails, getVodVideoIdByStreamId, setVodVideoId } from "@repo/supabase/queries/stream/vods";
import { getTwitchIntegrationByBroadcasterId, getUserPreferencesByUserId } from "@repo/supabase/queries/users/user";
import type { TwitchApi } from "@repo/twitch-api";
import type { StreamOfflineEvent } from "@repo/schemas/eventsub/stream";
import { syncTwitch } from "@/modules/streams/clip-sync";
import { streamEventsLogger } from "@repo/logger";
import { viewerCountPoller } from "@/modules/streams/viewer-count-poller";
import { setStreamUserState } from "@/lib/user-state";
import { findVideoIdForStream } from "@/modules/streams/stream-video";
import { markStreamOffline } from "@/modules/streams/offline-marker";
import { dropOnline } from "@/modules/streams/pending-online";
import { endGoLive } from "@/modules/discord-live/posts";
import { revokeLiveRole } from "@/modules/discord-live/role";
import { streamWentOffline } from "@/modules/workflows/intake";

export const handleStreamOffline = async (event: StreamOfflineEvent, TwitchAPI: TwitchApi) => {
  // First, so a stream.online still waiting on Helix sees it and backs off.
  markStreamOffline(event.broadcaster_user_id);

  // The same for one that a restart would pick up again.
  await dropOnline(event.broadcaster_user_id);

  // Stop polling viewer counts for this broadcaster
  viewerCountPoller.stopPolling(event.broadcaster_user_id);

  // The event carries no stream id; read it while the live row still says live.
  const streamId = await getCurrentStreamDetails(supabase, event.broadcaster_user_id);

  // Flip the go-live post in Discord to "ended" and take the live role away.
  // Both key on this broadcaster's rows, never throw, and nothing below
  // waits on them.
  void endGoLive(event.broadcaster_user_id);
  void revokeLiveRole(event.broadcaster_user_id);
  // The streamer's "I go offline" workflows. Never throws, nothing waits on it.
  void streamWentOffline(event.broadcaster_user_id, streamId);

  // Log the offline event while broadcaster_live_status still says live: the
  // logger stamps the row with the live stream_id and offset, and refuses
  // once is_live is false. Logging must never block the clip sync below —
  // rest-api may have missed stream.online (deploy, revoked sub), in which
  // case there is no live row to stamp against.
  try {
    await streamEventsLogger.logTwitchEvent({
      broadcaster_id: event.broadcaster_user_id,
      event_type: "stream.offline",
      event_data: event,
      metadata: null,
    });
  } catch (error) {
    reportBroadcasterError(supabase, error, "eventsub.stream-offline.log-event", event.broadcaster_user_id);
  }

  // update the database with the stream offline event
  await upsertBroadcasterLiveStatus(supabase, {
    broadcaster_id: event.broadcaster_user_id,
    is_live: false,
    broadcaster_name: event.broadcaster_user_name,
  });

  await setStreamUserState(event.broadcaster_user_id, null);

  // Last chance to attach the archive video to the stream row. The poller
  // gives up after a while; this runs before the clip sync below so clips
  // link to the video when it exists. Best-effort: the stream is tracked
  // either way.
  if (streamId) {
    try {
      if (!(await getVodVideoIdByStreamId(supabase, streamId))) {
        const videoId = await findVideoIdForStream(TwitchAPI, event.broadcaster_user_id, streamId);
        if (videoId) {
          await setVodVideoId(supabase, streamId, videoId);
        } else {
          console.warn(`[stream.offline] Stream ${streamId} ended without an archive video (VODs off?)`);
        }
      }
    } catch (error) {
      reportBroadcasterError(supabase, error, "eventsub.stream-offline.video-id", event.broadcaster_user_id, { streamId });
    }
  }

  const { data: user, error: userError } = await getTwitchIntegrationByBroadcasterId(supabase, event.broadcaster_user_id);

  if (userError || !user) throw new Error("User not found");

  // check the user preferences if they want to sync twitch clips when the stream goes offline
  const preferences = await getUserPreferencesByUserId(supabase, user.user_id);

  if (!preferences) throw new Error("Preferences not found");

  if (!preferences.sync_clips_on_end) return;

  // Use the reusable syncTwitch function
  const synced = await syncTwitch(event.broadcaster_user_id, TwitchAPI);
  // No browser is behind this one, so PostHog files it under "Automation";
  // charts on it must not use the bot filter. An account milestone, so it
  // builds the person profile; the email is set by the web app's sign-in.
  const skipped = !synced || "skipped" in synced;
  trackServer(
    user.user_id,
    "clips_synced",
    {
      trigger: "stream_end",
      skipped,
      ...(synced && "clipsCount" in synced ? { new_clip_count: synced.clipsCount } : {}),
    },
    { person: skipped ? {} : { reached: "clips_synced" } },
  );
};
