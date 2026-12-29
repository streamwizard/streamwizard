import {
  deleteDiscordChannelMessage,
  DiscordApiError,
  DiscordUnknownMessageError,
  editDiscordChannelMessage,
  type DiscordMessageBody,
} from "@repo/discord-api";
import { buildLiveAlert } from "@repo/discord-message/alerts";
import { supabase } from "@repo/supabase";
import {
  failAlertPost,
  getAlertTarget,
  giveBackAlertPost,
  markAlertPostLive,
  retryAlertPostLater,
  saveAlertPostDetails,
  type DiscordAlertPost,
  type DiscordAlertTarget,
} from "@repo/supabase/queries/discord/servers/alerts";
import { getServerSettings } from "@repo/supabase/queries/discord/servers/settings";
import { alertContent } from "@/modules/discord-servers/alerts/content";
import { pingFor } from "@/modules/discord-servers/alerts/ping";
import { isOfEarlierStream, placeOf, type LiveStream } from "@/modules/discord-servers/alerts/stream";
import { takeTurn, type Urgency } from "@/modules/discord-servers/discord-pace";
import {
  findClaimedPost,
  pauseOf,
  postingRefused,
  problemOf,
  sendClaimedPost,
  type ClaimedPost,
  type PostOutcome,
  type PostRow,
} from "@/modules/discord-servers/posting";
import { clearPostingProblems, type PostPlace } from "@/modules/discord-servers/posting-problems";

// The message of one alert post in Discord: sending it, and changing or
// deleting it later on.

/** A stream that is on this long pings nobody any more: its alert is late, for example because the bot couldn't use the channel. */
const PING_FOR_MS = 60 * 60_000;
/** Twitch ends a stream after 48 hours. */
const LONGEST_STREAM_MS = 48 * 60 * 60_000;

export const claimed = (post: DiscordAlertPost): ClaimedPost => ({
  ...placeOf(post),
  rowId: [post.id],
  attempts: post.attempts,
  firstTriedAt: post.first_tried_at,
  dueAt: post.next_attempt_at,
  until: new Date(post.ended_at ?? Date.parse(post.started_at) + LONGEST_STREAM_MS),
  urgency: "start",
});
const rowOf = (post: DiscordAlertPost): PostRow => ({
  sent: async (messageId) => {
    await markAlertPostLive(supabase, post.id, messageId);
    // It can still be about the stream before this one: the next look writes it again.
    if (post.attempts > 1 && isOfEarlierStream(post)) await saveAlertPostDetails(supabase, post, { title: null, category: null });
  },
  retryAt: (at) => retryAlertPostLater(supabase, post.id, at),
  notThere: (at) => giveBackAlertPost(supabase, post, at),
  failed: () => failAlertPost(supabase, post.id),
});

/** Where a claimed post is, for one that may not be sent as it is. See findClaimedPost(). */
export const findAlert = (post: DiscordAlertPost) => findClaimedPost(claimed(post), rowOf(post));

/** Sends the go-live message of a claimed post, with its ping. */
export async function sendAlert(post: DiscordAlertPost, target: DiscordAlertTarget, stream: LiveStream): Promise<PostOutcome> {
  const isNew = Date.now() - stream.startedAt.getTime() < PING_FOR_MS;
  const [content, ping] = await Promise.all([alertContent(target, stream), isNew ? pingFor(target) : null]);
  return sendClaimedPost({ ...claimed(post), sendToFollowers: target.send_to_followers }, buildLiveAlert(content, ping), rowOf(post));
}

/**
 * - done: Discord did it.
 * - message_gone: somebody deleted the message.
 * - channel_gone, not_allowed: shown on the dashboard, and the channel is left alone for 15 minutes.
 * - refused: Discord doesn't take what we sent. Reported.
 * - later: no answer, a rate limit, or no turn to ask. It says nothing about the message.
 */
export type ChangeOutcome = "done" | "message_gone" | "channel_gone" | "not_allowed" | "refused" | "later";

/**
 * Where an older message is, for its problems. They are about nobody once the
 * alert goes to another channel or is switched off: the streamer has nothing to
 * do about that message, and it says nothing about the channel of now.
 */
async function placeOfOlder(post: DiscordAlertPost): Promise<PostPlace> {
  const [target, settings] = await Promise.all([
    post.target_id ? getAlertTarget(supabase, post.guild_id, post.target_id) : null,
    getServerSettings(supabase, post.guild_id),
  ]);
  const isInUse = settings?.alerts_enabled && target?.enabled && target.channel_id === post.channel_id;
  return { ...placeOf(post), subjectId: isInUse ? post.target_id : null };
}

const REFUSALS = { missing_permission: "not_allowed", channel_gone: "channel_gone", message_refused: "refused" } as const;

async function change(
  post: DiscordAlertPost,
  urgency: Urgency,
  work: (messageId: string) => Promise<unknown>,
): Promise<ChangeOutcome> {
  if (!post.message_id) return "message_gone";
  const pause = pauseOf(placeOf(post));
  if (pause) return REFUSALS[pause.problem];
  if (!(await takeTurn(urgency))) return "later";
  try {
    await work(post.message_id);
  } catch (error) {
    if (!(error instanceof DiscordApiError)) throw error;
    if (error instanceof DiscordUnknownMessageError) return "message_gone";
    const problem = problemOf(error);
    if (!problem) return "later";
    await postingRefused(await placeOfOlder(post), problem, error);
    return REFUSALS[problem];
  }
  await clearPostingProblems(await placeOfOlder(post));
  return "done";
}

export const editMessage = (post: DiscordAlertPost, message: DiscordMessageBody, urgency: Urgency): Promise<ChangeOutcome> =>
  change(post, urgency, (messageId) => editDiscordChannelMessage(post.channel_id, messageId, message));

export const deleteMessage = (post: DiscordAlertPost): Promise<ChangeOutcome> =>
  change(post, "end", (messageId) => deleteDiscordChannelMessage(post.channel_id, messageId));
