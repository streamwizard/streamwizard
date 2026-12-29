import { reportError } from "@repo/sentry";
import { supabase } from "@repo/supabase";
import { setVodVideoId, upsertVod } from "@repo/supabase/queries/stream/vods";
import { markBroadcasterOffline, upsertBroadcasterLiveStatus } from "@repo/supabase/queries/stream/live-status";
import type { TwitchApi } from "@repo/twitch-api";
import type { StreamOnlineEvent } from "@repo/schemas/eventsub/stream";
import { streamEventsLogger } from "@repo/logger";
import type { RestApiHandlerContext } from "@/modules/eventsub/registry";
import { liveStreamWatcher } from "@/modules/streams/live-stream-watcher";
import { retry } from "@/lib/retry";
import { setStreamUserState } from "@/lib/user-state";
import { logStreamOnlineFailed } from "@/lib/platform-events";
import { bestEffort } from "@/modules/streams/best-effort";
import { findVideoIdForStream } from "@/modules/streams/stream-video";
import { postGoLive } from "@/modules/discord-live/posts";
import { grantLiveRole } from "@/modules/discord-live/role";
import { resolveLiveTarget } from "@/modules/discord-live/target";
import { discordServersOnStreamStart } from "@/modules/discord-servers/stream-events";
import { backgroundWork } from "@/lib/background-work";
import { wentOfflineSince } from "@/modules/streams/offline-marker";
import { keepOnline, takeOnline } from "@/modules/streams/pending-online";
import { streamWentLive } from "@/modules/workflows/intake";

/**
 * Waits between Helix lookups. EventSub can fire before /streams lists the
 * stream, so one empty answer doesn't mean it's gone. About two minutes total;
 * the handler runs detached, so the webhook reply doesn't wait on this.
 */
export const STREAM_LOOKUP_DELAYS_MS = [5_000, 15_000, 30_000, 60_000];

/**
 * Waits between tries of the two writes a stream can't be tracked without.
 * Twitch already has its answer, so nothing else runs them again.
 */
const REQUIRED_WRITE_DELAYS_MS = [1_000, 5_000, 15_000];

/**
 * The live stream matching this stream.online event, retrying while Helix
 * returns nothing, a different stream or an error. Stops early once
 * stream.offline arrives for the broadcaster. Reads with the app token: live
 * streams are public, and the streamer's own token may need a new sign-in.
 */
async function waitForStream(twitchApi: TwitchApi, event: StreamOnlineEvent, since: Date, delays: number[]) {
  for (let attempt = 0; ; attempt++) {
    let error: unknown = null;
    try {
      const stream = await twitchApi.streams.getStreamWithAppToken(event.broadcaster_user_id);
      if (stream?.id === event.id) return { stream, error };
    } catch (lookupError) {
      error = lookupError;
    }
    if (attempt >= delays.length || wentOfflineSince(event.broadcaster_user_id, since)) return { stream: undefined, error };
    await Bun.sleep(delays[attempt]!);
  }
}

export const handleStreamOnline = async (
  event: StreamOnlineEvent,
  { twitchApi, userId, happenedBy }: RestApiHandlerContext,
  delays: number[] = STREAM_LOOKUP_DELAYS_MS,
  writeDelays: number[] = REQUIRED_WRITE_DELAYS_MS,
) => {
  //   check if the stream is of type "live"
  if (event.type !== "live") return;

  const startedAt = Date.now();
  const kept = await keepOnline(event);
  const { stream, error: lookupError } = await waitForStream(twitchApi, event, happenedBy, delays);
  const waitedSeconds = Math.round((Date.now() - startedAt) / 1000);
  const wentOffline = () => wentOfflineSince(event.broadcaster_user_id, happenedBy);
  const logEndedEarly = () =>
    logStreamOnlineFailed(event.broadcaster_user_id, "ended_before_tracked", event.id, waitedSeconds);

  // Bailing out abandons the whole stream.online pipeline — no stream row, no
  // live status, no user_state, no viewer counts — while returning normally.
  // An offline that landed while we waited means the stream ended straight
  // away (a quick restart): expected, so no Sentry. Checked even when Helix
  // did return the stream, so a late answer can't mark the channel live again
  // after offline already cleared it.
  if (wentOffline()) {
    if (kept) await takeOnline(event);
    return logEndedEarly();
  }

  // Twitch still doesn't list a stream it told us is live, or the lookup kept
  // failing. Sentry gets the error and the Discord log channel gets
  // stream.online_failed so staff can see it without digging.
  if (!stream) {
    if (kept) await takeOnline(event);
    reportError(lookupError ?? new Error("stream.online: stream not found"), "eventsub.stream-online", {
      userId,
      streamId: event.id,
      waitedSeconds,
    });
    await logStreamOnlineFailed(event.broadcaster_user_id, "stream_not_found", event.id, waitedSeconds);
    return;
  }

  // During a deploy the old and the new process can both be waiting. One of them goes on.
  if (kept && !(await takeOnline(event))) return;

  // The streamer's "I go live" workflows. Only a shutdown waits on it.
  // First, so a failure in our own bookkeeping below can't stop them.
  backgroundWork.run("eventsub.stream-online.workflows", streamWentLive(userId, stream), { userId });

  // vods is the per-stream row every other table hangs off, so it goes first.
  await retry(
    () => upsertVod(supabase, { broadcaster_id: stream.user_id, stream_id: stream.id, started_at: stream.started_at }),
    writeDelays,
  );

  // The archive video is optional. VODs may be off for this channel, or Helix
  // may not list the archive for a few minutes yet. Either way the stream is
  // tracked; the watcher and stream.offline keep trying to fill it in.
  const attached = await bestEffort(
    "eventsub.stream-online.video-id",
    userId,
    async () => {
      const found = await findVideoIdForStream(twitchApi, stream.user_id, stream.id);
      if (found) await setVodVideoId(supabase, stream.id, found);
      return found;
    },
    { streamId: stream.id },
  );
  const videoId = attached ?? null;
  if (!videoId) {
    console.log(`[stream.online] No archive video yet for stream ${stream.id} (${stream.user_id}), will backfill`);
  }

  // Asked again before every try: an offline that landed since the lookup
  // has already cleared the row, and this must not set it live again.
  const markedLive = await retry(async () => {
    if (wentOffline()) return false;
    await upsertBroadcasterLiveStatus(supabase, {
      broadcaster_id: stream.user_id,
      broadcaster_name: stream.user_name,
      is_live: true,
      stream_started_at: stream.started_at,
      stream_ended_at: null,
      title: stream.title,
      stream_id: stream.id,
      category_id: stream.game_id,
      category_name: stream.game_name,
    });
    return true;
  }, writeDelays);
  if (!markedLive) return logEndedEarly();
  const live = { broadcasterId: stream.user_id, userId, streamId: stream.id, videoId };

  // Durable copy for overlays that were NOT connected when this fired.
  await setStreamUserState(userId, { id: stream.id, startedAt: stream.started_at });

  // stream.offline landed while the two writes above were under way. It did
  // its own clean-up, which they may have undone: clear them again and stop.
  // A row that can't be cleared gets the watcher, which ends the stream itself.
  if (wentOffline()) {
    await setStreamUserState(userId, null);
    const cleared = await bestEffort(
      "eventsub.stream-online.clear-live-status",
      userId,
      async () => {
        await retry(() => markBroadcasterOffline(supabase, stream.user_id, new Date(), stream.id), writeDelays);
        return true;
      },
      { streamId: stream.id },
    );
    if (!cleared) liveStreamWatcher.watch(live);
    return;
  }

  liveStreamWatcher.watch(live);

  await bestEffort("eventsub.stream-online.log-event", userId, () =>
    streamEventsLogger.logTwitchEvent({
      broadcaster_id: stream.user_id,
      event_type: "stream.online",
      event_data: event,
      metadata: null,
    }),
  );

  // Go-live post and live role in the StreamWizard Discord. One lookup of the
  // guild settings and the linked account feeds both. None of it throws and
  // nothing here waits on Discord, so a slow or failing API can't hold up
  // the pipeline.
  backgroundWork.run(
    "eventsub.stream-online.discord-live",
    resolveLiveTarget(userId).then((target) =>
      Promise.all([postGoLive(stream, target), grantLiveRole(stream, target)]),
    ),
    { streamId: stream.id },
  );

  // The same in the Discord servers of streamers. Never throws, nothing waits on it.
  discordServersOnStreamStart({
    broadcasterId: stream.user_id,
    userId,
    login: stream.user_login,
    name: stream.user_name,
    streamId: stream.id,
    startedAt: new Date(stream.started_at),
    title: stream.title || null,
    categoryId: stream.game_id || null,
    category: stream.game_name || null,
  });
};
