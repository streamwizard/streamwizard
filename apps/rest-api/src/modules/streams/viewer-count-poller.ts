import { reportError } from "@repo/sentry";
import { supabase } from "@repo/supabase";
import { getLiveBroadcasters, markBroadcasterOffline } from "@repo/supabase/queries/stream/live-status";
import { insertViewerCount } from "@repo/supabase/queries/stream/viewer-counts";
import { TwitchApi } from "@repo/twitch-api";
import { backgroundWork } from "@/lib/background-work";
import type { Job } from "@/lib/interval-job";
import { finishStream } from "@/modules/streams/finish-stream";
import { pullLiveClips } from "@/modules/streams/live-clips";
import { StreamOver, type LiveRound, type LiveStream, type LiveStreamRecord } from "@/modules/streams/live-round";
import { attachLiveVideo } from "@/modules/streams/live-video";

/**
 * Polling interval in milliseconds (5 minutes)
 */
const POLLING_INTERVAL_MS = 5 * 60 * 1000;

/**
 * Helix /streams occasionally omits a live channel for a single request. Only
 * this many empty answers in a row are treated as the stream having ended.
 */
const MAX_CONSECUTIVE_STREAM_MISSES = 3;

/**
 * What a round does after the viewer sample, each with its Sentry context.
 * None of them can cost the sample or the step after it. The video goes first,
 * so the clips of the same round can link to it.
 */
const EXTRA_STEPS: [string, (round: LiveRound) => Promise<void>][] = [
  ["viewer-count-poller.video-id", attachLiveVideo],
  ["viewer-count-poller.clips", pullLiveClips],
];

interface PolledStream extends LiveStreamRecord {
  intervalId: NodeJS.Timeout;
  consecutiveMisses: number;
  /** When the current run of misses began; the best end time we have when stream.offline never came. */
  missingSince: Date | null;
}

/**
 * ViewerCountPoller manages periodic polling of viewer counts for active streams.
 * It starts polling when a stream goes online and stops when it goes offline.
 * When Twitch no longer lists the stream but stream.offline never came, or
 * couldn't clear the live row, the poller ends the stream itself.
 */
class ViewerCountPoller implements Job {
  readonly name = "viewer-count-poller";
  private activePollers = new Map<string, PolledStream>();

  /**
   * Start polling viewer counts for a broadcaster's stream
   */
  startPolling(stream: LiveStream): void {
    const { broadcasterId, streamId } = stream;
    const existing = this.activePollers.get(broadcasterId);

    if (existing?.streamId === streamId) {
      console.log(`[ViewerCountPoller] Already polling for broadcaster ${broadcasterId}`);
      return;
    }

    // A different stream id means stream.offline never reached us and the
    // streamer has since restarted. The old poller would keep filing samples
    // under the dead stream id, so replace it.
    if (existing) {
      console.log(
        `[ViewerCountPoller] Stream changed for broadcaster ${broadcasterId} ` +
          `(${existing.streamId} -> ${streamId}), restarting poller`,
      );
      this.stopPolling(broadcasterId);
    }

    console.log(`[ViewerCountPoller] Starting polling for broadcaster ${broadcasterId}, stream ${streamId}`);

    const polled: PolledStream = {
      ...stream,
      intervalId: setInterval(() => this.runRound("viewer-count-poller.tick", polled), POLLING_INTERVAL_MS),
      consecutiveMisses: 0,
      missingSince: null,
      videoLookups: 0,
      lastClipPullAt: null,
    };
    this.activePollers.set(broadcasterId, polled);

    // Record initial viewer count immediately
    this.runRound("viewer-count-poller.start", polled);
  }

  private runRound(context: string, polled: PolledStream): void {
    const { broadcasterId, userId, streamId } = polled;
    backgroundWork.run(context, this.tick(broadcasterId, polled), { userId, streamId });
  }

  /**
   * Stop polling for a broadcaster
   * @param broadcasterId - The broadcaster's Twitch user ID
   * @param streamId - Only stop when this is the stream being polled
   */
  stopPolling(broadcasterId: string, streamId?: string): void {
    const state = this.activePollers.get(broadcasterId);
    if (state && streamId && state.streamId !== streamId) return;

    if (state) {
      console.log(`[ViewerCountPoller] Stopping polling for broadcaster ${broadcasterId}`);
      clearInterval(state.intervalId);
      this.activePollers.delete(broadcasterId);
    } else {
      console.log(`[ViewerCountPoller] No active polling found for broadcaster ${broadcasterId}`);
    }
  }

  /**
   * Check if a broadcaster is currently being polled
   * @param broadcasterId - The broadcaster's Twitch user ID
   */
  isPolling(broadcasterId: string): boolean {
    return this.activePollers.has(broadcasterId);
  }

  /**
   * Get count of active pollers (for monitoring)
   */
  getActivePollerCount(): number {
    return this.activePollers.size;
  }

  /** Picks up the streams that were live across the restart. */
  start(): void {
    void this.resume();
  }

  /**
   * No more rounds. One that is running keeps its state, so it can finish what
   * it is writing; it is background work, which shutdown waits for.
   */
  async stop(): Promise<void> {
    for (const { intervalId } of this.activePollers.values()) clearInterval(intervalId);
  }

  /**
   * Restart pollers for every broadcaster the database still marks live.
   * Pollers only exist in memory, so a deploy mid-stream would otherwise end
   * viewer samples and live clips for that stream. Never throws: a failure
   * here must not take the API down with it.
   */
  async resume(): Promise<void> {
    try {
      const live = await getLiveBroadcasters(supabase);
      for (const { broadcaster_id, stream_id, user_id } of live) {
        this.startPolling({ broadcasterId: broadcaster_id, userId: user_id, streamId: stream_id });
      }
      console.log(`[ViewerCountPoller] Resumed ${live.length} poller(s) from broadcaster_live_status`);
    } catch (error) {
      reportError(error, "viewer-count-poller.resume");
    }
  }

  /**
   * One polling round: viewer sample, then the extra steps. Public so tests can
   * drive it without timers; the interval is the only production caller.
   *
   * `polled` ties the round to the start call that scheduled it: once polling
   * stopped, or started again for a new stream, the round writes nothing more.
   */
  async tick(broadcasterId: string, polled = this.activePollers.get(broadcasterId)): Promise<void> {
    if (!polled || !this.isCurrent(polled)) return;
    const { streamId } = polled;

    try {
      const twitchApi = new TwitchApi(broadcasterId);
      // The app token: live streams are public, and a streamer whose own token
      // needs a new sign-in must still be seen going offline.
      const stream = await twitchApi.streams.getStreamWithAppToken(broadcasterId);

      if (!this.isCurrent(polled)) return;

      if (!stream) {
        polled.consecutiveMisses++;
        polled.missingSince ??= new Date();
        if (polled.consecutiveMisses >= MAX_CONSECUTIVE_STREAM_MISSES) {
          console.log(
            `[ViewerCountPoller] Stream not found for ${broadcasterId} ` +
              `${polled.consecutiveMisses} times in a row, ending the stream`,
          );
          await this.endStream(polled, polled.missingSince, twitchApi);
        } else {
          console.log(
            `[ViewerCountPoller] Stream not found for ${broadcasterId} ` +
              `(miss ${polled.consecutiveMisses}/${MAX_CONSECUTIVE_STREAM_MISSES}), keeping poller`,
          );
        }
        return;
      }

      if (stream.id !== streamId) {
        // stream.offline was missed and a new stream is up. Samples for the new
        // stream need its own start call; nothing to record for the old one.
        console.log(
          `[ViewerCountPoller] Stream id changed for ${broadcasterId} ` +
            `(${streamId} -> ${stream.id}), ending the old stream`,
        );
        await this.endStream(polled, polled.missingSince ?? new Date(), twitchApi);
        return;
      }

      polled.consecutiveMisses = 0;
      polled.missingSince = null;

      const round = this.roundFor(polled, twitchApi, new Date(stream.started_at));

      // Calculate offset from stream start
      const offsetSeconds = Math.floor((round.now.getTime() - round.streamStartedAt.getTime()) / 1000);

      // Insert viewer count record
      await insertViewerCount(round.db, {
        stream_id: streamId,
        broadcaster_id: broadcasterId,
        viewer_count: stream.viewer_count,
        game_id: stream.game_id || null,
        game_name: stream.game_name || null,
        title: stream.title || null,
        offset_seconds: offsetSeconds,
        recorded_at: round.now.toISOString(),
      });

      console.log(
        `[ViewerCountPoller] Recorded ${stream.viewer_count} viewers for ${broadcasterId} ` +
          `at offset ${Math.floor(offsetSeconds / 60)}m ${offsetSeconds % 60}s`,
      );

      for (const [context, step] of EXTRA_STEPS) {
        if (!this.isCurrent(polled)) return;
        await step(round).catch((error: unknown) => this.report(error, context, polled));
      }
    } catch (error) {
      this.report(error, "viewer-count-poller.record", polled);
    }
  }

  /**
   * Does what stream.offline would have done for a stream that is over. When
   * the live row can't be cleared this throws with the poller still running,
   * so the next round tries again. A row that was cleared already, or that
   * names a newer stream, needs nothing more than the poller stopping.
   */
  private async endStream(polled: PolledStream, endedAt: Date, twitchApi: TwitchApi): Promise<void> {
    const { broadcasterId, userId, streamId } = polled;

    const cleared = await markBroadcasterOffline(supabase, broadcasterId, endedAt, streamId);
    // stream.offline or a new stream.online took over while that was written.
    if (!this.isCurrent(polled)) return;

    this.stopPolling(broadcasterId);
    if (cleared) await finishStream({ broadcasterId, userId, streamId, endedAt }, twitchApi);
  }

  /** Whether this is still the stream on the channel: not stopped, and not replaced by a new start. */
  private isCurrent(polled: PolledStream): boolean {
    return this.activePollers.get(polled.broadcasterId) === polled;
  }

  /** What the steps of a round get. Its `db` is where every step finds out that the stream is over. */
  private roundFor(polled: PolledStream, twitchApi: TwitchApi, streamStartedAt: Date): LiveRound {
    const isCurrent = () => this.isCurrent(polled);
    return {
      stream: polled,
      twitchApi,
      streamStartedAt,
      now: new Date(),
      get db() {
        if (!isCurrent()) throw new StreamOver();
        return supabase;
      },
    };
  }

  private report(error: unknown, context: string, { userId, streamId }: PolledStream): void {
    if (error instanceof StreamOver) return;
    reportError(error, context, { userId, streamId });
  }
}

// Export singleton instance
export const viewerCountPoller = new ViewerCountPoller();
