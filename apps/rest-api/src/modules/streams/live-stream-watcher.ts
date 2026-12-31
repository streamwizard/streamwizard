import { reportError } from "@repo/sentry";
import { supabase } from "@repo/supabase";
import { getLiveBroadcasters, markBroadcasterOffline } from "@repo/supabase/queries/stream/live-status";
import { TwitchApi } from "@repo/twitch-api";
import { backgroundWork } from "@/lib/background-work";
import { createIntervalJob, type Job } from "@/lib/interval-job";
import { finishStream } from "@/modules/streams/finish-stream";
import { pullLiveClips } from "@/modules/streams/live-clips";
import { StreamOver, type LiveRound, type LiveStream, type LiveStreamRecord } from "@/modules/streams/live-round";
import { attachLiveVideo } from "@/modules/streams/live-video";
import { recordViewerCount } from "@/modules/streams/viewer-count";

/** Time between two rounds of a stream, and between two looks for streams nobody here watches (5 minutes). */
const ROUND_INTERVAL_MS = 5 * 60 * 1000;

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
  ["live-stream-watcher.video-id", attachLiveVideo],
  ["live-stream-watcher.clips", pullLiveClips],
];

interface WatchedStream extends LiveStreamRecord {
  intervalId: NodeJS.Timeout;
  consecutiveMisses: number;
  /** When the current run of misses began; the best end time we have when stream.offline never came. */
  missingSince: Date | null;
}

/**
 * Asks Twitch about every live stream every few minutes, from stream.online
 * until stream.offline, and stores a sample of the viewer count, the archive
 * video and the new clips. When Twitch no longer lists the stream but stream.offline
 * never came, or couldn't clear the live row, the watcher ends the stream
 * itself.
 *
 * The one record of a stream is here. The steps of a round get it, and are
 * small functions of their own.
 */
class LiveStreamWatcher implements Job {
  readonly name = "live-stream-watcher";
  private streams = new Map<string, WatchedStream>();
  private readonly resuming = createIntervalJob({
    name: this.name,
    firstDelayMs: 0,
    intervalMs: ROUND_INTERVAL_MS,
    pass: (signal) => this.resume(signal),
    onDone: (count) => {
      if (count > 0) console.log(`[live-stream-watcher] Picked up ${count} live stream(s)`);
    },
    errorContext: "live-stream-watcher.resume",
  });

  /** Starts the rounds of a stream, the first one right away. */
  watch(stream: LiveStream): void {
    const { broadcasterId, streamId } = stream;
    const existing = this.streams.get(broadcasterId);

    if (existing?.streamId === streamId) {
      console.log(`[live-stream-watcher] Already watching broadcaster ${broadcasterId}`);
      return;
    }

    // A different stream id means stream.offline never reached us and the
    // streamer has since restarted. The old rounds would keep filing samples
    // under the dead stream id, so replace them.
    if (existing) {
      console.log(
        `[live-stream-watcher] Stream changed for broadcaster ${broadcasterId} ` +
          `(${existing.streamId} -> ${streamId}), starting over`,
      );
      this.unwatch(broadcasterId);
    }

    console.log(`[live-stream-watcher] Watching broadcaster ${broadcasterId}, stream ${streamId}`);

    const watched: WatchedStream = {
      ...stream,
      intervalId: setInterval(() => this.runRound("live-stream-watcher.tick", watched), ROUND_INTERVAL_MS),
      consecutiveMisses: 0,
      missingSince: null,
      videoLookups: 0,
      lastClipPullAt: null,
    };
    this.streams.set(broadcasterId, watched);

    this.runRound("live-stream-watcher.start", watched);
  }

  private runRound(context: string, watched: WatchedStream): void {
    const { broadcasterId, userId, streamId } = watched;
    backgroundWork.run(context, this.tick(broadcasterId, watched), { userId, streamId });
  }

  /**
   * Stops the rounds of a channel's stream.
   * @param streamId - Only stop when this is the stream being watched
   */
  unwatch(broadcasterId: string, streamId?: string): void {
    const state = this.streams.get(broadcasterId);
    if (state && streamId && state.streamId !== streamId) return;

    if (state) {
      console.log(`[live-stream-watcher] No longer watching broadcaster ${broadcasterId}`);
      clearInterval(state.intervalId);
      this.streams.delete(broadcasterId);
    } else {
      console.log(`[live-stream-watcher] Wasn't watching broadcaster ${broadcasterId}`);
    }
  }

  isWatching(broadcasterId: string): boolean {
    return this.streams.has(broadcasterId);
  }

  watchedCount(): number {
    return this.streams.size;
  }

  /** Picks up the streams that were live across the restart, and keeps looking for more. */
  start(): void {
    this.resuming.start();
  }

  /**
   * No more rounds. One that is running keeps its state, so it can finish what
   * it is writing; it is background work, which shutdown waits for.
   */
  async stop(): Promise<void> {
    const stopped = this.resuming.stop();
    for (const { intervalId } of this.streams.values()) clearInterval(intervalId);
    await stopped;
  }

  /**
   * Watches every stream the database marks live and this process doesn't
   * watch yet, and returns how many. The records only exist in memory, so
   * without this a deploy mid-stream would end the viewer samples and live
   * clips. Not only at the start: during a deploy the old process can still
   * mark a stream live after this one looked.
   */
  async resume(signal?: AbortSignal): Promise<number> {
    const live = await getLiveBroadcasters(supabase);
    if (signal?.aborted) return 0;
    // A channel with a record is left to its own rounds: they see a new stream themselves.
    const unwatched = live.filter(({ broadcaster_id }) => !this.streams.has(broadcaster_id));
    for (const { broadcaster_id, stream_id, user_id } of unwatched) {
      this.watch({ broadcasterId: broadcaster_id, userId: user_id, streamId: stream_id });
    }
    return unwatched.length;
  }

  /**
   * One round: viewer sample, then the extra steps. Public so tests can drive
   * it without timers; the interval is the only production caller.
   *
   * `watched` ties the round to the start call that scheduled it: once the
   * stream isn't watched any more, or a new one is, it writes nothing more.
   */
  async tick(broadcasterId: string, watched = this.streams.get(broadcasterId)): Promise<void> {
    if (!watched || !this.isCurrent(watched)) return;
    const { streamId } = watched;

    try {
      const twitchApi = new TwitchApi(broadcasterId);
      // The app token: live streams are public, and a streamer whose own token
      // needs a new sign-in must still be seen going offline.
      const stream = await twitchApi.streams.getStreamWithAppToken(broadcasterId);

      if (!this.isCurrent(watched)) return;

      if (!stream) {
        watched.consecutiveMisses++;
        watched.missingSince ??= new Date();
        if (watched.consecutiveMisses >= MAX_CONSECUTIVE_STREAM_MISSES) {
          console.log(
            `[live-stream-watcher] Stream not found for ${broadcasterId} ` +
              `${watched.consecutiveMisses} times in a row, ending the stream`,
          );
          await this.endStream(watched, watched.missingSince, twitchApi);
        } else {
          console.log(
            `[live-stream-watcher] Stream not found for ${broadcasterId} ` +
              `(miss ${watched.consecutiveMisses}/${MAX_CONSECUTIVE_STREAM_MISSES}), still watching`,
          );
        }
        return;
      }

      if (stream.id !== streamId) {
        // stream.offline was missed and a new stream is up. Samples for the new
        // stream need its own start call; nothing to record for the old one.
        console.log(
          `[live-stream-watcher] Stream id changed for ${broadcasterId} ` +
            `(${streamId} -> ${stream.id}), ending the old stream`,
        );
        await this.endStream(watched, watched.missingSince ?? new Date(), twitchApi);
        return;
      }

      watched.consecutiveMisses = 0;
      watched.missingSince = null;

      const round = this.roundFor(watched, twitchApi, new Date(stream.started_at));
      await recordViewerCount(round, stream);
      for (const [context, step] of EXTRA_STEPS) {
        if (!this.isCurrent(watched)) return;
        await step(round).catch((error: unknown) => this.report(error, context, watched));
      }
    } catch (error) {
      this.report(error, "live-stream-watcher.record", watched);
    }
  }

  /**
   * Does what stream.offline would have done for a stream that is over. When
   * the live row can't be cleared this throws with the stream still watched,
   * so the next round tries again. A row that was cleared already, or that
   * names a newer stream, needs nothing more than the rounds stopping.
   */
  private async endStream(watched: WatchedStream, endedAt: Date, twitchApi: TwitchApi): Promise<void> {
    const { broadcasterId, userId, streamId } = watched;

    const cleared = await markBroadcasterOffline(supabase, broadcasterId, endedAt, streamId);
    // stream.offline or a new stream.online took over while that was written.
    if (!this.isCurrent(watched)) return;

    this.unwatch(broadcasterId);
    if (cleared) await finishStream({ broadcasterId, userId, streamId, endedAt }, twitchApi);
  }

  /** Whether this is still the stream on the channel: not stopped, and not replaced by a new start. */
  private isCurrent(watched: WatchedStream): boolean {
    return this.streams.get(watched.broadcasterId) === watched;
  }

  /** What the steps of a round get. Its `db` is where every step finds out that the stream is over. */
  private roundFor(watched: WatchedStream, twitchApi: TwitchApi, streamStartedAt: Date): LiveRound {
    const isCurrent = () => this.isCurrent(watched);
    return {
      stream: watched,
      twitchApi,
      streamStartedAt,
      now: new Date(),
      get db() {
        if (!isCurrent()) throw new StreamOver();
        return supabase;
      },
    };
  }

  private report(error: unknown, context: string, { userId, streamId }: WatchedStream): void {
    if (error instanceof StreamOver) return;
    reportError(error, context, { userId, streamId });
  }
}

// Export singleton instance
export const liveStreamWatcher = new LiveStreamWatcher();
