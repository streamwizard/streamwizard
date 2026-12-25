import type { DiscordMessageBody } from "@repo/discord-api";
import { alertStream, buildEndedAlert } from "@repo/discord-message/alerts";
import { supabase } from "@repo/supabase";
import {
  endAlertPosts,
  getAlertTarget,
  listOpenAlertPosts,
  markAlertPostEnded,
  moveAlertPost,
  retryAlertPostLater,
  saveAlertPostDetails,
  type DiscordAlertPost,
} from "@repo/supabase/queries/discord/servers/alerts";
import { TtlCache } from "@repo/ttl-cache";
import { TwitchApi } from "@repo/twitch-api";
import { LIVE_POST_COOLDOWN_MS } from "@/modules/discord-live/posts";
import { deleteMessage, editMessage } from "@/modules/discord-servers/alerts/message";

// What a post says once its stream is over: the message is changed, deleted or
// left as it is (on_end). Also for a server where alerts were switched off or
// that ended in the meantime.

/**
 * A post that is deleted at the end says that the stream is over for this long
 * first. A stream that drops and comes back can then go on in the same message,
 * without a second ping.
 */
const DELETE_AFTER_MS = LIVE_POST_COOLDOWN_MS + 2 * 60_000;

/** The next try after no usable answer: longer each time, up to 5 minutes. */
const RETRY_STEP_MS = 15_000;
const RETRY_MAX_MS = 5 * 60_000;
/** The bot may not touch the message: tried again this often, in case it gets its permission back. */
const NOT_ALLOWED_RETRY_MS = 15 * 60_000;
/** And no longer than this after the stream. */
const GIVE_UP_AFTER_MS = 24 * 60 * 60_000;

type Channel = { login: string; name: string; avatarUrl: string | null };

/** Channels of posts whose target was deleted during the stream. */
const channels = new TtlCache<Channel>({ ttlMs: 10 * 60_000, maxEntries: 1_000 });

/** Null when Twitch no longer knows the channel. */
async function channelOf(post: DiscordAlertPost): Promise<Channel | null> {
  const target = post.target_id ? await getAlertTarget(supabase, post.guild_id, post.target_id) : null;
  if (target) return { login: target.broadcaster_login, name: target.broadcaster_name, avatarUrl: target.avatar_url };
  return channels.fetch(post.broadcaster_id, async () => {
    const user = await new TwitchApi().search.lookupUser(post.broadcaster_id);
    return user ? { login: user.login, name: user.display_name, avatarUrl: user.profile_image_url } : null;
  });
}

/** The message of a stream that is over. Null when Twitch no longer knows the channel: a post can't link to it any more, and goes. */
async function endedMessage(post: DiscordAlertPost): Promise<DiscordMessageBody | null> {
  const channel = await channelOf(post);
  if (!channel) return null;
  const lengthSeconds = post.ended_at ? (Date.parse(post.ended_at) - Date.parse(post.started_at)) / 1000 : null;
  return buildEndedAlert({ ...alertStream({ ...channel, title: post.title, game: post.category }), lengthSeconds });
}

/** The stream came back while its end was being written, so the message is written again at the next look at the stream. */
async function rewriteIfItWentOn(post: DiscordAlertPost): Promise<void> {
  const open = await listOpenAlertPosts(supabase, [post.broadcaster_id]);
  const wentOn = open.find(({ id }) => id === post.id);
  if (wentOn) await saveAlertPostDetails(supabase, wentOn, { title: null, category: null });
}

/** Handles the end of a post: its row has ended_at. */
export async function finishPost(post: DiscordAlertPost): Promise<void> {
  const endedAt = Date.parse(post.ended_at ?? "") || Date.now();
  const deletes = post.on_end === "delete" && Date.now() >= endedAt + DELETE_AFTER_MS;

  if (post.on_end !== "keep") {
    const message = deletes ? null : await endedMessage(post);
    const outcome = message ? await editMessage(post, message, "end") : await deleteMessage(post);

    if (outcome === "later") {
      const wait = Math.min(RETRY_STEP_MS * Math.max(post.attempts, 1), RETRY_MAX_MS);
      return retryAlertPostLater(supabase, post.id, new Date(Date.now() + wait));
    }
    if (outcome === "not_allowed" && Date.now() < endedAt + GIVE_UP_AFTER_MS) {
      return retryAlertPostLater(supabase, post.id, new Date(Date.now() + NOT_ALLOWED_RETRY_MS));
    }
    if (outcome === "done" && message && post.on_end === "delete") {
      await retryAlertPostLater(supabase, post.id, new Date(endedAt + DELETE_AFTER_MS));
      return rewriteIfItWentOn(post);
    }
  }

  if (!(await markAlertPostEnded(supabase, post))) await rewriteIfItWentOn(post);
}

/**
 * The same for a message that says live again after its end was written: an
 * edit from before the end came through late. A post that is done isn't handed
 * out for another try, so it is opened first and then ended again.
 */
export async function finishAgain(post: DiscordAlertPost): Promise<void> {
  if (!post.ended_at) return;
  if (post.state === "ended") {
    const { broadcaster_id: broadcasterId, stream_id: streamId, started_at: startedAt, title, category } = post;
    const opened = await moveAlertPost(supabase, post, { id: streamId, startedAt, title, category });
    // It went on for a new stream, which writes the message itself.
    if (!opened) return;
    await saveAlertPostDetails(supabase, opened, { title, category });
    await endAlertPosts(supabase, { broadcasterId, streamId, endedAt: new Date(post.ended_at) });
  }
  await finishPost(post);
}
