import { buildUpdatedAlert } from "@repo/discord-message/alerts";
import { supabase } from "@repo/supabase";
import {
  getLatestAlertPost,
  listActiveTargetsOf,
  listOpenAlertPosts,
  moveAlertPost,
  openAlertPost,
  saveAlertPostDetails,
  type DiscordAlertPost,
  type DiscordAlertTarget,
} from "@repo/supabase/queries/discord/servers/alerts";
import { env } from "@/env";
import { LIVE_POST_COOLDOWN_MS } from "@/modules/discord-live/posts";
import { alertContent } from "@/modules/discord-servers/alerts/content";
import { endReplaced, isOnAgain, isOver } from "@/modules/discord-servers/alerts/end";
import { editMessage, sendAlert } from "@/modules/discord-servers/alerts/message";
import { toRow, type LiveStream } from "@/modules/discord-servers/alerts/stream";
import { eachApart } from "@/modules/discord-servers/each-apart";

// The go-live post, in every server that follows the channel. Both stream.online
// and the poll call this, in every process: the row in the database decides who
// posts, and a stream that had its post never gets another.

/** An older stream isn't news any more, for example after rest-api was down. */
const NEWS_FOR_MS = 60 * 60_000;
/** A post that is still being sent can go on for the next stream. An older one was left behind. */
const SENDING_FOR_MS = 3 * 60_000;
/** With many servers, or while Discord is slow, the last ones wait for minutes. Then what was read at the start is read again. */
const LIST_COUNTS_FOR_MS = 20_000;
/** Another process can change the post at the same moment. More often in a row than this is a fault. */
const MAX_TRIES = 3;

/** Whether this target announces a stream that started then. */
export const isNewsFor = (target: DiscordAlertTarget, stream: LiveStream): boolean =>
  // StreamWizard's own server has its own go-live posts.
  target.guild_id !== env.DISCORD_GUILD_ID &&
  Date.now() - stream.startedAt.getTime() < NEWS_FOR_MS &&
  Date.parse(target.post_from) <= stream.startedAt.getTime();

/** Whether a stream that dropped and came back goes on in the post it had. */
function goesOn(post: DiscordAlertPost, target: DiscordAlertTarget, stream: LiveStream): boolean {
  if (post.state === "failed" || post.channel_id !== target.channel_id) return false;
  if (post.state === "sending") return Date.now() - Date.parse(post.first_tried_at) < SENDING_FOR_MS;
  return !post.ended_at || stream.startedAt.getTime() - Date.parse(post.ended_at) < LIVE_POST_COOLDOWN_MS;
}

/** "new_post": that message can't be used any more. "changed": another process had the post first. */
async function goOn(post: DiscordAlertPost, target: DiscordAlertTarget, stream: LiveStream): Promise<"done" | "new_post" | "changed"> {
  // The message first: one that was deleted can't go on. Whoever sends a post
  // that isn't sent yet goes on doing that.
  const edited =
    post.state === "sending" ? null : await editMessage(post, buildUpdatedAlert(await alertContent(target, stream)), "start");
  if (edited === "message_gone" || edited === "channel_gone" || edited === "refused") return "new_post";

  const moved = await moveAlertPost(supabase, post, toRow(stream));
  if (!moved) return "changed";
  if (edited === "done") await saveAlertPostDetails(supabase, moved, stream);
  return "done";
}

async function announceTo(target: DiscordAlertTarget, stream: LiveStream): Promise<void> {
  for (let attempt = 0; attempt < MAX_TRIES; attempt++) {
    const last = await getLatestAlertPost(supabase, target.id);
    // Announced before, also when it has ended since; or a late answer about a stream before the last one.
    if (last && (last.stream_id === stream.streamId || Date.parse(last.started_at) >= stream.startedAt.getTime())) return;

    const result = last && goesOn(last, target, stream) ? await goOn(last, target, stream) : "new_post";
    if (result === "done") return;
    if (result === "changed") continue;
    const post = await openAlertPost(supabase, target, toRow(stream));
    if (post) await sendAlert(post, target, stream);
    return;
  }
  throw new Error("The last alert of a target kept changing");
}

/** The targets as they are when their turn comes: one can be switched off or changed while the others are posted. */
function targetsOfNow(broadcasterId: string, listed: readonly DiscordAlertTarget[]) {
  const byId = (targets: readonly DiscordAlertTarget[]) => new Map(targets.map((target) => [target.id, target]));
  let current = Promise.resolve(byId(listed));
  let readAt = Date.now();
  return async (id: string): Promise<DiscordAlertTarget | null> => {
    if (Date.now() - readAt >= LIST_COUNTS_FOR_MS) {
      readAt = Date.now();
      current = listActiveTargetsOf(supabase, broadcasterId).then(byId);
    }
    return (await current).get(id) ?? null;
  };
}

/** A stream that was taken for over is still on. Its posts go on, and say so at the next look at it. */
export async function resumeLive(stream: LiveStream, targets: readonly DiscordAlertTarget[]): Promise<void> {
  isOnAgain(stream);
  await eachApart(
    targets,
    (target) => target.guild_id,
    { context: "discord-servers.alert-resume" },
    async (target) => {
      const last = await getLatestAlertPost(supabase, target.id);
      if (last?.stream_id === stream.streamId && last.ended_at) await moveAlertPost(supabase, last, toRow(stream));
    },
  );
}

/** A channel is live: its post in every server that follows it. `known` saves asking for what the caller has already. */
export async function announceLive(
  stream: LiveStream,
  known?: { targets: readonly DiscordAlertTarget[]; open: readonly DiscordAlertPost[] },
): Promise<void> {
  const [targets, open] = known
    ? [known.targets, known.open]
    : await Promise.all([
        listActiveTargetsOf(supabase, stream.broadcasterId),
        listOpenAlertPosts(supabase, [stream.broadcasterId]),
      ]);
  const targetNow = targetsOfNow(stream.broadcasterId, targets);
  await endReplaced(stream, open);
  await eachApart(
    targets.filter((target) => isNewsFor(target, stream)),
    (target) => target.guild_id,
    { context: "discord-servers.alert-start" },
    async ({ id }) => {
      const target = await targetNow(id);
      if (target && isNewsFor(target, stream) && !isOver(stream)) await announceTo(target, stream);
    },
  );
}
