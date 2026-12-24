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
  markAlertPostLive,
  retryAlertPostLater,
  type DiscordAlertPost,
  type DiscordAlertTarget,
} from "@repo/supabase/queries/discord/servers/alerts";
import { getServerSettings } from "@repo/supabase/queries/discord/servers/settings";
import { alertContent } from "@/modules/discord-servers/alerts/content";
import { pingFor } from "@/modules/discord-servers/alerts/ping";
import { placeOf, type LiveStream } from "@/modules/discord-servers/alerts/stream";
import { isPostingPaused, postingRefused, problemOf, sendClaimedPost, type PostOutcome } from "@/modules/discord-servers/posting";
import { clearPostingProblems, type PostPlace } from "@/modules/discord-servers/posting-problems";

// The message of one alert post in Discord: sending it, and changing or
// deleting it later on.

/** Sends the message of a claimed post. */
export const sendMessage = (post: DiscordAlertPost, message: DiscordMessageBody): Promise<PostOutcome> =>
  sendClaimedPost({ ...placeOf(post), rowId: [post.id] }, message, {
    sent: (messageId) => markAlertPostLive(supabase, post.id, messageId),
    retryAt: (at) => retryAlertPostLater(supabase, post.id, at),
    failed: () => failAlertPost(supabase, post.id),
  });

/** Sends the go-live message of a claimed post, with its ping. */
export async function sendAlert(post: DiscordAlertPost, target: DiscordAlertTarget, stream: LiveStream): Promise<PostOutcome> {
  const [content, ping] = await Promise.all([alertContent(target, stream), pingFor(target)]);
  return sendMessage(post, buildLiveAlert(content, ping));
}

/**
 * - done: Discord did it.
 * - message_gone: somebody deleted the message.
 * - channel_gone, not_allowed: shown on the dashboard, and the channel is left alone for 15 minutes.
 * - refused: Discord doesn't take what we sent. Reported.
 * - later: no answer, or a rate limit. It says nothing about the message.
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

async function change(post: DiscordAlertPost, work: (messageId: string) => Promise<unknown>): Promise<ChangeOutcome> {
  if (!post.message_id) return "message_gone";
  if (isPostingPaused(placeOf(post))) return "not_allowed";
  try {
    await work(post.message_id);
  } catch (error) {
    if (!(error instanceof DiscordApiError)) throw error;
    if (error instanceof DiscordUnknownMessageError) return "message_gone";
    const problem = problemOf(error);
    if (!problem || problem === "not_sent") return "later";
    await postingRefused(await placeOfOlder(post), problem, error);
    return REFUSALS[problem];
  }
  await clearPostingProblems(await placeOfOlder(post));
  return "done";
}

export const editMessage = (post: DiscordAlertPost, message: DiscordMessageBody): Promise<ChangeOutcome> =>
  change(post, (messageId) => editDiscordChannelMessage(post.channel_id, messageId, message));

export const deleteMessage = (post: DiscordAlertPost): Promise<ChangeOutcome> =>
  change(post, (messageId) => deleteDiscordChannelMessage(post.channel_id, messageId));
