import { buildUpdatedAlert, PREVIEW_AFTER_MS } from "@repo/discord-message/alerts";
import { supabase } from "@repo/supabase";
import {
  getLatestAlertPost,
  listActiveTargetsOf,
  listOpenAlertPosts,
  saveAlertPostDetails,
  sendAlertPostAnew,
  type DiscordAlertPost,
  type DiscordAlertTarget,
} from "@repo/supabase/queries/discord/servers/alerts";
import { alertContent } from "@/modules/discord-servers/alerts/content";
import { finishAgain } from "@/modules/discord-servers/alerts/finish";
import { editMessage } from "@/modules/discord-servers/alerts/message";
import type { ChannelNow } from "@/modules/discord-servers/alerts/stream";
import { eachApart } from "@/modules/discord-servers/each-apart";

// Keeps the post of a running stream current: its title, category and picture.

/**
 * How often a post gets a new picture. Twitch makes one about every 5 minutes,
 * but each time is an edit in every server that follows the channel, and all of
 * them share the bot's one limit. Every 10 minutes is still a picture of now to
 * somebody who opens the channel.
 */
export const PICTURE_EVERY_MS = 10 * 60_000;

/** Twitch's list of streams runs behind channel.update. For this long after a change it may still have the old title. */
const LIST_IS_BEHIND_MS = 2 * 60_000;

type Shown = Pick<ChannelNow, "title" | "category">;

const saysSomethingElse = (post: DiscordAlertPost, now: Shown) => post.title !== now.title || post.category !== now.category;

/** A post that went on for a new stream has neither until it is written again. */
const isUnwritten = (post: DiscordAlertPost) => post.title === null && post.category === null;

/** Whether a post has to be written again, going by Twitch's list of streams. */
export function needsUpdate(post: DiscordAlertPost, listed: Shown, now = Date.now()): boolean {
  const written = Date.parse(post.updated_at);
  // The first real picture, in place of the category's cover.
  const firstPicture = Date.parse(post.started_at) + PREVIEW_AFTER_MS;
  if (now - written >= PICTURE_EVERY_MS || (written < firstPicture && now >= firstPicture)) return true;
  return saysSomethingElse(post, listed) && (isUnwritten(post) || now - written >= LIST_IS_BEHIND_MS);
}

/** Writes the message of a running stream again. */
export async function updatePost(post: DiscordAlertPost, target: DiscordAlertTarget, channel: ChannelNow): Promise<void> {
  const stream = { ...channel, streamId: post.stream_id, startedAt: new Date(post.started_at) };
  const outcome = await editMessage(post, buildUpdatedAlert(await alertContent(target, stream)), "rest");
  if (outcome === "not_allowed" || outcome === "channel_gone") return;

  // The stream can have ended while this was under way, and this edit can have
  // landed on top of the message that says so, also when Discord's answer got
  // lost. Then that one is written again.
  const { title, category } = channel;
  const latest = outcome === "done" || outcome === "later" ? await getLatestAlertPost(supabase, target.id) : null;
  if (latest?.id === post.id && latest.stream_id === post.stream_id && latest.ended_at) {
    return finishAgain({ ...latest, title, category });
  }
  if (outcome === "later") return;
  // The message was deleted before this stream started, while Discord didn't
  // answer. What a moderator deletes during the stream stays away.
  const isOfEarlierStream = Date.parse(post.first_tried_at) < Date.parse(post.started_at);
  if (outcome === "message_gone" && isUnwritten(post) && isOfEarlierStream) return sendAlertPostAnew(supabase, post, { title, category });
  // Also for a message that is gone, so it isn't tried again every minute.
  await saveAlertPostDetails(supabase, post, { title, category });
}

/** Twitch says that a channel changed its title or category. */
export async function updateLive(channel: ChannelNow): Promise<void> {
  const open = (await listOpenAlertPosts(supabase, [channel.broadcasterId])).filter(
    (post) => post.state === "live" && saysSomethingElse(post, channel),
  );
  if (open.length === 0) return;
  const targets = new Map((await listActiveTargetsOf(supabase, channel.broadcasterId)).map((target) => [target.id, target]));
  await eachApart(
    open,
    (post) => post.guild_id,
    { context: "discord-servers.alert-update" },
    async (post) => {
      const target = post.target_id ? targets.get(post.target_id) : undefined;
      if (target) await updatePost(post, target, channel);
    },
  );
}
