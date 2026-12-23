import { supabase } from "@repo/supabase";
import { markBroadcasterOffline } from "@repo/supabase/queries/stream/live-status";
import { getCurrentStreamDetails } from "@repo/supabase/queries/stream/vods";
import type { TwitchApi } from "@repo/twitch-api";
import type { StreamOfflineEvent } from "@repo/schemas/eventsub/stream";
import { streamEventsLogger } from "@repo/logger";
import { bestEffort } from "@/modules/streams/best-effort";
import { finishStream } from "@/modules/streams/finish-stream";
import { markStreamOffline } from "@/modules/streams/offline-marker";
import { viewerCountPoller } from "@/modules/streams/viewer-count-poller";

export const handleStreamOffline = async (event: StreamOfflineEvent, twitchApi: TwitchApi) => {
  const broadcasterId = event.broadcaster_user_id;
  const endedAt = new Date();

  // First, so a stream.online still waiting on Helix sees it and backs off.
  markStreamOffline(broadcasterId);

  // The event carries no stream id; read it while the live row still says live.
  const streamId = await getCurrentStreamDetails(supabase, broadcasterId);

  // Log the offline event while broadcaster_live_status still says live: the
  // logger stamps the row with the live stream_id and offset, and refuses
  // once is_live is false. Logging must never block the steps below:
  // rest-api may have missed stream.online (deploy, revoked sub), in which
  // case there is no live row to stamp against.
  await bestEffort("eventsub.stream-offline.log-event", broadcasterId, () =>
    streamEventsLogger.logTwitchEvent({
      broadcaster_id: broadcasterId,
      event_type: "stream.offline",
      event_data: event,
      metadata: null,
    }),
  );

  const cleared = await bestEffort("eventsub.stream-offline.live-status", broadcasterId, async () => {
    await markBroadcasterOffline(supabase, broadcasterId, endedAt);
    return true;
  });

  // The viewer poller clears the live row itself once Twitch stops listing
  // the stream, so when the write above failed it has to keep running.
  if (cleared) viewerCountPoller.stopPolling(broadcasterId);
  else if (streamId) viewerCountPoller.startPolling(broadcasterId, streamId);

  await finishStream({ broadcasterId, streamId, endedAt }, twitchApi);
};
