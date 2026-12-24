import { supabase } from "@repo/supabase";
import { endAlertPosts, listOpenAlertPosts, type DiscordAlertPost } from "@repo/supabase/queries/discord/servers/alerts";
import { handleAlertPosts } from "@/modules/discord-servers/alerts/posts";
import type { LiveStream } from "@/modules/discord-servers/alerts/stream";
import { PICTURE_EVERY_MS } from "@/modules/discord-servers/alerts/update";

/** A stream is over: its posts say so, in every server that has one. */
export async function endLive({ broadcasterId, streamId, endedAt }: { broadcasterId: string; streamId: string | null; endedAt: Date }): Promise<void> {
  // Without an id: what ran at that moment, and not a stream that started since.
  const streamIds = streamId
    ? [streamId]
    : (await listOpenAlertPosts(supabase, [broadcasterId]))
        .filter((post) => Date.parse(post.started_at) <= endedAt.getTime())
        .map((post) => post.stream_id);

  let ended = 0;
  for (const id of new Set(streamIds)) ended += await endAlertPosts(supabase, { broadcasterId, streamId: id, endedAt });
  if (ended > 0) await handleAlertPosts();
}

/**
 * A newer stream is on, so the one these open posts are about is over and
 * nobody told us. It ended somewhere after we last wrote in a post: while a
 * stream runs that is at least every PICTURE_EVERY_MS.
 */
export async function endReplaced(stream: LiveStream, open: readonly DiscordAlertPost[]): Promise<void> {
  const replaced = open.filter(
    (post) => post.stream_id !== stream.streamId && Date.parse(post.started_at) < stream.startedAt.getTime(),
  );
  for (const streamId of new Set(replaced.map((post) => post.stream_id))) {
    const posts = replaced.filter((post) => post.stream_id === streamId);
    const lastWritten = Math.max(...posts.map((post) => Date.parse(post.updated_at)));
    const endedAt = new Date(Math.min(lastWritten + PICTURE_EVERY_MS, stream.startedAt.getTime()));
    await endAlertPosts(supabase, { broadcasterId: stream.broadcasterId, streamId, endedAt });
  }
}
