import { buildRecap } from "@repo/discord-message/recap";
import { reportError } from "@repo/sentry";
import { supabase } from "@repo/supabase";
import { reportProblem } from "@repo/supabase/queries/discord/servers/problems";
import {
  type DiscordRecapPost,
  claimRecapPosts,
  failRecap,
  giveBackRecap,
  markRecapPosted,
  retryRecapLater,
} from "@repo/supabase/queries/discord/servers/recap";
import { getServerState } from "@repo/supabase/queries/discord/servers/servers";
import { getUserIdentity } from "@repo/supabase/queries/users/identity";
import { TwitchApi } from "@repo/twitch-api";
import { eachClaimed } from "@/modules/discord-servers/each-apart";
import { type ClaimedPost, type PostRow, findClaimedPost, sendClaimedPost } from "@/modules/discord-servers/posting";
import { clearCodes } from "@/modules/discord-servers/posting-problems";
import { readStreamNumbers } from "@/modules/discord-servers/recap/stream-numbers";
import { findTopClips } from "@/modules/discord-servers/recap/top-clips";

// Sends the recaps that are due. The database knows when that is: see
// save_discord_recap_part() and claim_discord_recap_posts().

/** After this nobody waits for it any more. Until then it waits for Discord, or for a channel the bot can use. */
const TRIED_FOR_MS = 12 * 60 * 60_000;

interface RecapChannel {
  broadcasterId: string;
  userId: string;
  name: string;
  url: string;
  hasSubs: boolean;
}

/** The channel as Twitch names it now, or else as it was at the last sign-in. Null when the account has no channel any more. */
async function findChannel(broadcasterId: string, userId: string): Promise<RecapChannel | null> {
  const [identity, user] = await Promise.all([
    getUserIdentity(supabase, { userId }),
    new TwitchApi().search.lookupUser(broadcasterId).catch((error: unknown) => {
      reportError(error, "discord-servers.recap-channel", { userId });
      return undefined;
    }),
  ]);
  if (!identity?.twitch) return null;
  const name = user?.display_name || identity.twitch.username;
  const login = user?.login ?? name.toLowerCase();
  // A name in another script says nothing about the address of the channel.
  if (!/^\w+$/.test(login)) throw new Error("Twitch didn't answer, and the login can't be told from the saved name");
  return {
    broadcasterId,
    userId,
    name,
    url: `https://www.twitch.tv/${login}`,
    hasSubs: Boolean(user?.broadcaster_type ?? identity.twitch.broadcasterType),
  };
}

const claimed = (post: DiscordRecapPost, channelId: string): ClaimedPost => ({
  guildId: post.guild_id,
  feature: "recap",
  channelId,
  rowId: [post.guild_id, post.stream_id],
  attempts: post.attempts,
  firstTriedAt: post.first_tried_at ?? post.due_at,
  dueAt: post.next_attempt_at,
  until: new Date(Date.parse(post.due_at) + TRIED_FOR_MS),
  urgency: "rest",
});
const rowOf = (post: DiscordRecapPost, channelId: string): PostRow => ({
  sent: (messageId) => markRecapPosted(supabase, post, { channelId, messageId }),
  retryAt: (at) => retryRecapLater(supabase, post, at, channelId),
  notThere: (at) => giveBackRecap(supabase, post, at),
  failed: () => failRecap(supabase, post),
});

async function sendRecap(post: DiscordRecapPost): Promise<void> {
  // It may be in the channel it was sent to before, whatever the settings say now.
  const triedIn = post.attempts > 1 ? post.channel_id : null;
  const guildId = post.guild_id;
  const server = await getServerState(supabase, guildId);
  if (!server?.broadcasterId) return failRecap(supabase, post);

  const channelId = server.settings.recap_channel_id;
  if (!channelId) {
    await reportProblem(supabase, {
      guildId,
      feature: "recap",
      code: "no_channel",
      detail: "The recap has no channel to go to. Pick one.",
    });
    return failRecap(supabase, post);
  }
  await clearCodes({ guildId, feature: "recap" }, ["no_channel"]);

  if (triedIn && triedIn !== channelId) {
    if ((await findClaimedPost(claimed(post, triedIn), rowOf(post, triedIn))) === "absent") await giveBackRecap(supabase, post, new Date());
    return;
  }

  const channel = await findChannel(server.broadcasterId, server.server.user_id);
  if (!channel) return failRecap(supabase, post);
  const { startedAt, ...numbers } = await readStreamNumbers(channel, post.stream_ids);
  const message = buildRecap({
    ...numbers,
    streamer: channel.name,
    url: channel.url,
    text: server.settings.recap_text ?? "",
    clips: startedAt ? await findTopClips(channel, { from: startedAt, until: post.due_at }) : [],
  });
  // Nothing known about the stream, so nothing to tell.
  if (!message) return failRecap(supabase, post);

  await sendClaimedPost(claimed(post, channelId), message, rowOf(post, channelId));
}

/** One pass: every recap that is due, or that didn't get through before. */
export async function sendRecaps(signal: AbortSignal): Promise<void> {
  await eachClaimed(
    () => claimRecapPosts(supabase),
    (post) => post.guild_id,
    { context: "discord-servers.recap", signal },
    sendRecap,
  );
}
