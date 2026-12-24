import { DiscordApiError, DiscordRateLimitError, sendDiscordChannelMessage, type DiscordMessageBody } from "@repo/discord-api";
import { discordNonce } from "@repo/discord-api/nonce";
import { reportError } from "@repo/sentry";
import { TtlCache } from "@repo/ttl-cache";
import { env } from "@/env";
import {
  clearPostingProblems,
  reportPostingProblem,
  type PostingProblem,
  type PostPlace,
} from "@/modules/discord-servers/posting-problems";

// Sending one post in a streamer's server: go-live alerts, clips and recaps.
// The caller has claimed the row in the database; this sends it and turns the
// answer into the row's next state and into a problem on the dashboard.

/** The next try after no usable answer. A rate limit names its own time. */
const RETRY_AFTER_MS = 15_000;
/** At least this long until the next try, also when Discord names a shorter time. */
const RETRY_MIN_MS = 1_000;
/** How long a channel is left alone once Discord said that the bot may not post there. Too many of those answers get our address blocked. */
const PAUSE_MS = 15 * 60_000;
/** A post that was first tried longer ago than this is no news, such as one from before the bot came back to a server. */
const GIVEN_UP_IS_NEWS_MS = 15 * 60_000;

/** One claimed post: where it goes, and which row it is. */
export interface ClaimedPost extends PostPlace {
  /** The row's primary key. The same row always gives the same nonce, so a second try never posts twice. */
  rowId: readonly string[];
}

/** What to write in the row, with the queries of its table. */
export interface PostRow {
  sent(messageId: string): Promise<unknown>;
  retryAt(at: Date): Promise<unknown>;
  failed(): Promise<unknown>;
}

/**
 * - sent: it is in Discord and the row holds the message id.
 * - later: no answer, or a rate limit; the claim function hands the row out again.
 * - failed: Discord doesn't take it. The row is closed and the dashboard says why.
 */
export type PostOutcome = "sent" | "later" | "failed";

type ChannelOfFeature = Pick<PostPlace, "guildId" | "feature" | "channelId">;

// Per channel, so one that is closed to the bot doesn't hold up the others of
// that server. In memory: after a restart it takes one more refusal.
const paused = new TtlCache<true>({ ttlMs: PAUSE_MS, maxEntries: 10_000 });
const pauseKey = ({ guildId, feature, channelId }: ChannelOfFeature) => `${guildId}:${feature}:${channelId}`;

/**
 * Whether Discord refused this feature in this channel in the last 15 minutes.
 * Ask before a row is made: without a row the post can still go out later.
 */
export const isPostingPaused = (channel: ChannelOfFeature): boolean => paused.get(pauseKey(channel)) === true;

/** The channels where the last post got no answer. */
const unanswered = new TtlCache<true>({ ttlMs: PAUSE_MS, maxEntries: 10_000 });

/**
 * Whether this feature's last post in this channel still waits for an answer of
 * Discord, or was given up in the last 15 minutes. For a feature that can keep
 * the next one: a row is tried for 3 minutes, so each one that is made while
 * Discord is down is a post that never comes.
 */
export const isWaitingForDiscord = (channel: ChannelOfFeature): boolean => unanswered.get(pauseKey(channel)) === true;

/** What an error of Discord says about the post, or null when it says nothing about it: try again later. */
export function problemOf(error: DiscordApiError): PostingProblem | null {
  switch (error.kind) {
    case "not_allowed":
      return "missing_permission";
    case "gone":
      return "channel_gone";
    case "refused":
      return "message_refused";
    case "slow_down":
    case "unavailable":
      return null;
  }
}

/** When to try again after an error that says nothing about the post. */
export function retryTime(error: DiscordApiError): Date {
  const waitMs = error instanceof DiscordRateLimitError ? error.retryAfterSeconds * 1000 : RETRY_AFTER_MS;
  return new Date(Date.now() + Math.max(waitMs, RETRY_MIN_MS));
}

/** Discord refused a post or an edit: a problem on the dashboard, and a pause for a channel the bot can't use. */
export async function postingRefused(place: PostPlace, problem: PostingProblem, error: DiscordApiError): Promise<void> {
  if (problem === "message_refused") {
    // Nothing the streamer can see or change: what we sent wasn't right.
    reportError(error, "discord-servers.message-refused", { guildId: place.guildId, feature: place.feature });
  } else {
    paused.set(pauseKey(place), true);
  }
  await reportPostingProblem(place, problem);
}

/**
 * Sends a post whose row the caller has claimed (by making it, or from the
 * claim function), with the row's own nonce. Writes what became of it in the
 * row, and adds or clears the problem on the dashboard. Throws when the
 * database does, or for a fault of our own: the row then stays claimed and is
 * handed out again after a minute.
 */
export async function sendClaimedPost(post: ClaimedPost, message: DiscordMessageBody, row: PostRow): Promise<PostOutcome> {
  // StreamWizard's own server has its own posts (discord-live) and never a row here.
  if (post.guildId === env.DISCORD_GUILD_ID) throw new Error("A post for a streamer's server was about to go to StreamWizard's own");

  // Refused a moment ago, and the pause is longer than a post is tried for.
  if (isPostingPaused(post)) {
    await row.failed();
    return "failed";
  }

  let messageId: string;
  try {
    const nonce = discordNonce(post.feature, ...post.rowId);
    ({ id: messageId } = await sendDiscordChannelMessage(post.channelId, { ...message, nonce, enforce_nonce: true }));
  } catch (error) {
    if (!(error instanceof DiscordApiError)) throw error;
    const problem = problemOf(error);
    if (!problem) {
      unanswered.set(pauseKey(post), true);
      await row.retryAt(retryTime(error));
      return "later";
    }
    unanswered.delete(pauseKey(post));
    await row.failed();
    await postingRefused(post, problem, error);
    return "failed";
  }

  unanswered.delete(pauseKey(post));
  await row.sent(messageId);
  await clearPostingProblems(post);
  return "sent";
}

/**
 * For a row the claim function gives back as 'failed': nothing worked for 3
 * minutes. Says so on the dashboard, unless that was too long ago to matter.
 */
export async function postGivenUp(place: PostPlace, firstTriedAt: string): Promise<void> {
  if (Date.now() - Date.parse(firstTriedAt) > GIVEN_UP_IS_NEWS_MS) return;
  unanswered.set(pauseKey(place), true);
  await reportPostingProblem(place, "not_sent");
}

/** For tests. */
export function resetPostingPauses(): void {
  paused.clear();
  unanswered.clear();
}
