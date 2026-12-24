import { supabase } from "@repo/supabase";
import { getLiveStream, markBroadcasterOffline } from "@repo/supabase/queries/stream/live-status";
import type { StreamOfflineEvent } from "@repo/schemas/eventsub/stream";
import { streamEventsLogger } from "@repo/logger";
import type { RestApiHandlerContext } from "@/modules/eventsub/registry";
import { retry } from "@/lib/retry";
import { bestEffort } from "@/modules/streams/best-effort";
import { finishStream } from "@/modules/streams/finish-stream";
import { markStreamOffline } from "@/modules/streams/offline-marker";
import { dropOnline } from "@/modules/streams/pending-online";
import { viewerCountPoller } from "@/modules/streams/viewer-count-poller";

/** Waits between tries of reading the live row, which every step below depends on. */
const LIVE_ROW_READ_DELAYS_MS = [1_000, 5_000, 15_000];

export const handleStreamOffline = async (
  event: StreamOfflineEvent,
  // When Twitch first sent the event, not when this delivery came in.
  { twitchApi, userId, happenedBy: endedAt }: RestApiHandlerContext,
  readDelays: number[] = LIVE_ROW_READ_DELAYS_MS,
) => {
  const broadcasterId = event.broadcaster_user_id;

  // First, so a stream.online still waiting on Helix sees it and backs off.
  markStreamOffline(broadcasterId, endedAt);
  // The same for one that a restart would pick up again.
  await dropOnline(broadcasterId, endedAt);

  // The event carries no stream id; read it while the live row still says live.
  // When it can't be read, the viewer poller ends the stream.
  const row = await bestEffort("eventsub.stream-offline.live-row", userId, async () => ({
    live: await retry(() => getLiveStream(supabase, broadcasterId), readDelays),
  }));
  if (!row) return;
  const { live } = row;
  // A late delivery: the channel is live again, with a stream this event isn't about.
  if (live?.startedAt && live.startedAt > endedAt) return;
  const streamId = live?.streamId ?? null;

  // Log the offline event while broadcaster_live_status still says live: the
  // logger stamps the row with the live stream_id and offset, and refuses
  // once is_live is false. Logging must never block the steps below:
  // rest-api may have missed stream.online (deploy, revoked sub), in which
  // case there is no live row to stamp against.
  await bestEffort("eventsub.stream-offline.log-event", userId, () =>
    streamEventsLogger.logTwitchEvent({
      broadcaster_id: broadcasterId,
      event_type: "stream.offline",
      event_data: event,
      metadata: null,
    }),
  );

  if (live) {
    const ofStream = streamId ?? undefined;
    const cleared = await bestEffort("eventsub.stream-offline.live-status", userId, () =>
      markBroadcasterOffline(supabase, broadcasterId, endedAt, ofStream),
    );

    // The viewer poller clears the live row itself once Twitch stops listing
    // the stream, so when the write above failed one has to be running.
    if (cleared) {
      viewerCountPoller.stopPolling(broadcasterId, ofStream);
    } else if (cleared === undefined && streamId && !viewerCountPoller.isPolling(broadcasterId)) {
      viewerCountPoller.startPolling({ broadcasterId, userId, streamId });
    }

    // The poller cleared the row first and finishes the stream itself, or a
    // newer stream is live by now: nothing left to do for this event.
    if (cleared === false) return;
  }

  await finishStream({ broadcasterId, userId, streamId, endedAt }, twitchApi);
};
