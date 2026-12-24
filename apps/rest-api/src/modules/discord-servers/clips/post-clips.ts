import { supabase } from "@repo/supabase";
import { buildClipPost } from "@repo/discord-message/clips";
import {
  type ActiveClipRule,
  type ClipToPost,
  type DiscordClipPost,
  type DiscordClipRule,
  claimClipPosts,
  failClipPost,
  getClipRule,
  getClipToPost,
  listActiveClipRules,
  listClipsShortOfViews,
  listClipsToPost,
  markClipPosted,
  openClipPost,
  retryClipPostLater,
} from "@repo/supabase/queries/discord/servers/clips";
import { askTwitchForClips, refreshViewCounts } from "@/modules/discord-servers/clips/twitch-clips";
import { checkRule } from "@/modules/discord-servers/clips/rule-problems";
import { eachApart } from "@/modules/discord-servers/each-apart";
import { type PostOutcome, isPostingPaused, isWaitingForDiscord, postGivenUp, sendClaimedPost } from "@/modules/discord-servers/posting";
import type { PostPlace } from "@/modules/discord-servers/posting-problems";

// New clips in the channels of streamers' servers. Which clips a rule still has
// to post, and that no clip goes out twice, is decided in the database
// (queries/discord/servers/clips): making the row of a post claims it.

/** Per rule and pass, so a busy stream doesn't fill a channel in one go. The rest goes out in the next minutes. */
const CLIPS_PER_PASS = 5;
/** Looked at per pass. More than go out, so a few deleted clips don't hold up the ones after them. */
const CLIPS_TO_CHECK = 25;

const placeOf = (row: DiscordClipPost): PostPlace => ({
  guildId: row.guild_id,
  feature: "clips",
  channelId: row.channel_id,
  subjectId: row.rule_id,
});

function send(row: DiscordClipPost, rule: DiscordClipRule, clip: ClipToPost): Promise<PostOutcome> {
  const message = buildClipPost({
    clipId: clip.twitch_clip_id,
    title: clip.title,
    creator: clip.creator_name,
    streamer: clip.broadcaster_name,
    text: rule.text,
  });
  return sendClaimedPost({ ...placeOf(row), rowId: [row.rule_id, row.twitch_clip_id] }, message, {
    sent: (messageId) => markClipPosted(supabase, row, messageId),
    retryAt: (at) => retryClipPostLater(supabase, row, at),
    failed: () => failClipPost(supabase, row),
  });
}

/** A post that didn't get through before, or whose sender stopped halfway. */
async function sendAgain(row: DiscordClipPost): Promise<void> {
  if (row.state === "failed") return postGivenUp(placeOf(row), row.first_tried_at);
  const [rule, clip] = await Promise.all([
    getClipRule(supabase, row.guild_id, row.rule_id),
    getClipToPost(supabase, row.twitch_clip_id),
  ]);
  if (rule?.enabled && clip) await send(row, rule, clip);
  // Switched off since, or the clip is no longer in our list.
  else await failClipPost(supabase, row);
}

/** A deleted clip gets a post that never goes out, so the rule doesn't look at it again. */
async function skipClip(rule: DiscordClipRule, twitchClipId: string): Promise<void> {
  const row = await openClipPost(supabase, rule, twitchClipId);
  if (row) await failClipPost(supabase, row);
}

/** Posts the next clips of one rule, oldest first. */
async function postNewClips(active: ActiveClipRule, signal: AbortSignal): Promise<void> {
  const { rule, userId } = active;
  const place = { guildId: rule.guild_id, feature: "clips" as const, channelId: rule.channel_id };
  if (isPostingPaused(place) || isWaitingForDiscord(place)) return;

  const waiting = await listClipsToPost(supabase, active, CLIPS_TO_CHECK);
  if (waiting.length === 0) return;
  const { there, deleted } = await askTwitchForClips(waiting, userId);
  for (const clipId of deleted) await skipClip(rule, clipId);

  for (const clip of waiting.filter(({ twitch_clip_id }) => there.has(twitch_clip_id)).slice(0, CLIPS_PER_PASS)) {
    if (signal.aborted || isPostingPaused(place)) return;
    const row = await openClipPost(supabase, rule, clip.twitch_clip_id);
    // Another process is posting this rule's clips. It goes on in the right order.
    if (!row) return;
    if ((await send(row, rule, clip)) === "later") return;
  }
}

/** One pass: what still has to be sent, then the new clips of every rule. */
export async function postClips(signal: AbortSignal): Promise<void> {
  await eachApart(await claimClipPosts(supabase), (row) => row.guild_id, { context: "discord-servers.clip-again", signal }, sendAgain);

  await eachApart(
    await listActiveClipRules(supabase),
    ({ rule }) => rule.guild_id,
    { context: "discord-servers.clips", signal },
    async (active) => {
      await checkRule(active);
      await postNewClips(active, signal);
    },
  );
}

/**
 * New view counts for the clips that only wait for those. Apart from this only
 * the sync at the end of a stream reads them again, and a clip can reach its
 * number days later.
 */
export async function refreshWaitingClips(signal: AbortSignal): Promise<void> {
  const rules = await listActiveClipRules(supabase);
  await eachApart(
    rules.filter(({ rule }) => rule.min_views > 0),
    ({ rule }) => rule.guild_id,
    { context: "discord-servers.clip-views", signal },
    async (active) => refreshViewCounts(await listClipsShortOfViews(supabase, active)),
  );
}
