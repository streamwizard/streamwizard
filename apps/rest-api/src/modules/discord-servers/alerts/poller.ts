import { reportError } from "@repo/sentry";
import { createReportThrottle, errorFingerprint } from "@repo/sentry/throttle";
import { supabase } from "@repo/supabase";
import {
  listFollowedChannels,
  listOpenAlertPosts,
  type DiscordAlertPost,
  type DiscordAlertTarget,
} from "@repo/supabase/queries/discord/servers/alerts";
import { getTwitchIntegrationByBroadcasterId } from "@repo/supabase/queries/users/user";
import { TtlCache } from "@repo/ttl-cache";
import type { Stream } from "@repo/types/helix";
import { announceLive, isNewsFor, resumeLive } from "@/modules/discord-servers/alerts/announce";
import { endLive, sawLive } from "@/modules/discord-servers/alerts/end";
import { fromHelix, type LiveStream } from "@/modules/discord-servers/alerts/stream";
import { needsUpdate, updatePost } from "@/modules/discord-servers/alerts/update";
import { eachApart } from "@/modules/discord-servers/each-apart";

// Asks Twitch who is live among the channels that servers follow. For somebody
// without a StreamWizard account this is all there is. For somebody with one,
// stream.online and stream.offline come first, and this only fills in what
// they missed.

/** Twitch takes this many channels in one request. */
const CHANNELS_PER_REQUEST = 100;
/** Twitch sometimes leaves a live channel out of one answer, so only this many in a row count as the end. */
const MISSES_TO_END = 3;
/** When a streamer's own login can't be asked for this many minutes, Twitch's list has the last word. */
const MISSES_WITHOUT_ANSWER = 30;
/** Twitch ends a stream after 48 hours. */
const LONGEST_STREAM_MS = 48 * 60 * 60_000;

export interface AlertPollerDeps {
  /** The live streams among these channels. Throws when Twitch can't be asked. */
  listStreams: (broadcasterIds: string[]) => Promise<Stream[]>;
  /** What is on, asked with the streamer's own login: that one also knows a stream that Twitch keeps out of its lists. */
  getOwnStream: (broadcasterId: string) => Promise<Stream | undefined>;
}

interface Misses {
  count: number;
  since: Date;
}

const keyOf = (broadcasterId: string, streamId: string) => `${broadcasterId}:${streamId}`;

/** One pass is one look at every channel. What it remembers between passes is which streams were missing. */
export function createAlertPoll({ listStreams, getOwnStream }: AlertPollerDeps) {
  const misses = new Map<string, Misses>();
  /** The streams that were ended here for being missing. One that Twitch lists again was on all along. */
  const takenForOver = new TtlCache<true>({ ttlMs: LONGEST_STREAM_MS, maxEntries: 5_000 });
  // An outage at Twitch or in the database would come back every minute.
  const allowReport = createReportThrottle({ intervalMs: 60 * 60_000 });
  const report = (error: unknown, context: string) => {
    if (allowReport(`${context} ${errorFingerprint(error)}`)) reportError(error, context);
  };

  /** The channels Twitch answered about, with their stream or null. One that isn't in here says nothing. */
  async function look(broadcasterIds: string[], signal?: AbortSignal): Promise<Map<string, LiveStream | null>> {
    const seen = new Map<string, LiveStream | null>();
    for (let at = 0; at < broadcasterIds.length && !signal?.aborted; at += CHANNELS_PER_REQUEST) {
      const asked = broadcasterIds.slice(at, at + CHANNELS_PER_REQUEST);
      try {
        const streams = new Map((await listStreams(asked)).map((stream) => [stream.user_id, fromHelix(stream)]));
        for (const id of asked) seen.set(id, streams.get(id) ?? null);
      } catch (error) {
        report(error, "discord-servers.alert-poll.streams");
      }
    }
    return seen;
  }

  async function announce(stream: LiveStream, targets: readonly DiscordAlertTarget[], open: readonly DiscordAlertPost[]) {
    const key = keyOf(stream.broadcasterId, stream.streamId);
    if (takenForOver.get(key)) {
      await resumeLive(stream, targets);
      takenForOver.delete(key);
      return;
    }
    const waiting = targets.filter(
      (target) =>
        isNewsFor(target, stream) &&
        !open.some((post) => post.target_id === target.id && post.stream_id === stream.streamId),
    );
    const isReplaced = open.some((post) => post.stream_id !== stream.streamId);
    if (waiting.length > 0 || isReplaced) await announceLive(stream, { targets: waiting, open });
  }

  /** Whether a stream that isn't in Twitch's list is over, asked with the login of a streamer who has an account here. */
  async function askStreamer(broadcasterId: string, streamId: string): Promise<"over" | "live" | "no_answer"> {
    try {
      const { data: account, error } = await getTwitchIntegrationByBroadcasterId(supabase, broadcasterId);
      if (error) throw error;
      if (!account) return "over";
      return (await getOwnStream(broadcasterId))?.id === streamId ? "live" : "over";
    } catch {
      // Mostly a login that needs a new sign-in, which the streamer hears about elsewhere.
      return "no_answer";
    }
  }

  async function countMiss(post: DiscordAlertPost): Promise<void> {
    const { broadcaster_id: broadcasterId, stream_id: streamId } = post;
    const key = keyOf(broadcasterId, streamId);
    const miss = misses.get(key) ?? { count: 0, since: new Date() };
    miss.count++;
    misses.set(key, miss);
    if (miss.count < MISSES_TO_END) return;

    const answer = await askStreamer(broadcasterId, streamId);
    if (answer === "no_answer" && miss.count < MISSES_WITHOUT_ANSWER) return;
    if (answer !== "live") {
      await endLive({ broadcasterId, streamId, endedAt: miss.since });
      takenForOver.set(key, true);
    }
    misses.delete(key);
  }

  return async function poll(signal?: AbortSignal): Promise<void> {
    const [followed, open] = await Promise.all([listFollowedChannels(supabase), listOpenAlertPosts(supabase)]);
    const postsOf = (broadcasterId: string) => open.filter((post) => post.broadcaster_id === broadcasterId);
    const seen = await look([...new Set([...followed.keys(), ...open.map((post) => post.broadcaster_id)])], signal);

    // Starts first: they are what people wait for.
    for (const stream of seen.values()) {
      if (signal?.aborted) return;
      if (!stream) continue;
      sawLive(stream);
      const { broadcasterId } = stream;
      await announce(stream, followed.get(broadcasterId) ?? [], postsOf(broadcasterId)).catch((error: unknown) =>
        report(error, "discord-servers.alert-poll.start"),
      );
    }

    const openStreams = new Map(open.map((post) => [keyOf(post.broadcaster_id, post.stream_id), post]));
    for (const key of misses.keys()) if (!openStreams.has(key)) misses.delete(key);
    for (const [key, post] of openStreams) {
      if (signal?.aborted) return;
      const stream = seen.get(post.broadcaster_id);
      if (stream) misses.delete(key);
      else if (stream === null) await countMiss(post).catch((error: unknown) => report(error, "discord-servers.alert-poll.end"));
    }

    const updates = open.flatMap((post) => {
      const stream = seen.get(post.broadcaster_id);
      const target = followed.get(post.broadcaster_id)?.find(({ id }) => id === post.target_id);
      if (!stream || !target || post.state !== "live" || post.stream_id !== stream.streamId) return [];
      return needsUpdate(post, stream) ? [{ post, target, stream }] : [];
    });
    await eachApart(
      updates,
      ({ post }) => post.guild_id,
      { context: "discord-servers.alert-update", signal },
      ({ post, target, stream }) => updatePost(post, target, stream),
    );
  };
}
