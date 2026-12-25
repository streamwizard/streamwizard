import { supabase } from "@repo/supabase";
import { endAlertPosts, listOpenAlertPosts, type DiscordAlertPost } from "@repo/supabase/queries/discord/servers/alerts";
import { TtlCache } from "@repo/ttl-cache";
import { handleAlertPosts } from "@/modules/discord-servers/alerts/posts";
import type { LiveStream } from "@/modules/discord-servers/alerts/stream";
import { PICTURE_EVERY_MS } from "@/modules/discord-servers/alerts/update";

/** Twitch ends a stream after 48 hours. */
const LONGEST_STREAM_MS = 48 * 60 * 60_000;

// The streams that ended. With many servers, or while Discord is slow, the last
// ones still wait for their go-live post by then, and they don't get one.
const over = new TtlCache<true>({ ttlMs: LONGEST_STREAM_MS, maxEntries: 5_000 });

export const isOver = ({ streamId }: Pick<LiveStream, "streamId">): boolean => over.get(streamId) === true;

/** It is still on after all. */
export const isOnAgain = ({ streamId }: Pick<LiveStream, "streamId">): void => over.delete(streamId);

/** When Twitch last listed a stream. */
const listedAt = new TtlCache<number>({ ttlMs: LONGEST_STREAM_MS, maxEntries: 5_000 });

export const sawLive = ({ streamId }: Pick<LiveStream, "streamId">): void => listedAt.set(streamId, Date.now());

/** For tests. */
export function forgetStreams(): void {
  over.clear();
  listedAt.clear();
}

/** A stream is over: its posts say so, in every server that has one. */
export async function endLive({ broadcasterId, streamId, endedAt }: { broadcasterId: string; streamId: string | null; endedAt: Date }): Promise<void> {
  // Without an id: what ran at that moment, and not a stream that started since.
  const streamIds = streamId
    ? [streamId]
    : (await listOpenAlertPosts(supabase, [broadcasterId]))
        .filter((post) => Date.parse(post.started_at) <= endedAt.getTime())
        .map((post) => post.stream_id);

  for (const id of streamIds) over.set(id, true);
  let ended = 0;
  for (const id of new Set(streamIds)) ended += await endAlertPosts(supabase, { broadcasterId, streamId: id, endedAt });
  if (ended > 0) await handleAlertPosts();
}

/**
 * A newer stream is on, so the one these open posts are about is over and
 * nobody told us. It ended after we last saw it in Twitch's list. This process
 * may not have looked yet: then it was somewhere after we last wrote in a post,
 * which is at least every PICTURE_EVERY_MS as long as Discord answers.
 */
export async function endReplaced(stream: LiveStream, open: readonly DiscordAlertPost[]): Promise<void> {
  const replaced = open.filter(
    (post) => post.stream_id !== stream.streamId && Date.parse(post.started_at) < stream.startedAt.getTime(),
  );
  for (const streamId of new Set(replaced.map((post) => post.stream_id))) {
    const posts = replaced.filter((post) => post.stream_id === streamId);
    const lastWritten = Math.max(...posts.map((post) => Date.parse(post.updated_at)));
    const lastSeen = listedAt.get(streamId) ?? lastWritten + PICTURE_EVERY_MS;
    const endedAt = new Date(Math.min(lastSeen, stream.startedAt.getTime()));
    await endAlertPosts(supabase, { broadcasterId: stream.broadcasterId, streamId, endedAt });
  }
}
