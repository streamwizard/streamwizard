import type { AlertStream, DiscordAlertPost, DiscordAlertTarget } from "@repo/supabase/queries/discord/servers/alerts";
import type { Stream } from "@repo/types/helix";
import type { PostPlace } from "@/modules/discord-servers/posting-problems";

/** What a channel shows now. */
export interface ChannelNow {
  broadcasterId: string;
  login: string;
  name: string;
  title: string | null;
  categoryId: string | null;
  category: string | null;
}

/** A stream that is on. */
export interface LiveStream extends ChannelNow {
  streamId: string;
  startedAt: Date;
}

export const fromHelix = (stream: Stream): LiveStream => ({
  broadcasterId: stream.user_id,
  login: stream.user_login,
  name: stream.user_name,
  streamId: stream.id,
  startedAt: new Date(stream.started_at),
  title: stream.title || null,
  categoryId: stream.game_id || null,
  category: stream.game_name || null,
});

/** The stream as the post's row has it. */
export const toRow = (stream: LiveStream): AlertStream => ({
  id: stream.streamId,
  startedAt: stream.startedAt.toISOString(),
  title: stream.title,
  category: stream.category,
});

/** A post's stream from its row, for a try later on. The row doesn't know the category's id. */
export const fromRow = (post: DiscordAlertPost, target: DiscordAlertTarget): LiveStream => ({
  broadcasterId: post.broadcaster_id,
  login: target.broadcaster_login,
  name: target.broadcaster_name,
  streamId: post.stream_id,
  startedAt: new Date(post.started_at),
  title: post.title,
  categoryId: null,
  category: post.category,
});

/** The post was made for the stream before this one, and went on for it. */
export const isOfEarlierStream = (post: DiscordAlertPost): boolean => Date.parse(post.first_tried_at) < Date.parse(post.started_at);

/** Where a post is, and the target its problems are about. */
export const placeOf = (post: DiscordAlertPost): PostPlace => ({
  guildId: post.guild_id,
  feature: "alerts",
  channelId: post.channel_id,
  subjectId: post.target_id,
});
