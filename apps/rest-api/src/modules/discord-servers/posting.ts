import { DiscordApiError, DiscordRateLimitError, publishToFollowers, sendDiscordChannelMessage, type DiscordMessageBody } from "@repo/discord-api";
import { discordNonce } from "@repo/discord-api/nonce";
import { reportError } from "@repo/sentry";
import { TtlCache } from "@repo/ttl-cache";
import { env } from "@/env";
import { takeTurn, type Urgency } from "@/modules/discord-servers/discord-pace";
import { componentIdFor, findMessage, withComponentId } from "@/modules/discord-servers/find-message";
import {
  clearPostingProblems,
  reportPostingProblem,
  type PostingProblem,
  type PostPlace,
} from "@/modules/discord-servers/posting-problems";

// Sending one post in a streamer's server: go-live alerts, clips and recaps.
// The caller has claimed the row in the database; this sends it and turns the
// answer into the row's next state and into a problem on the dashboard.
//
// An answer can get lost while the message did get through. Such a post is
// never sent again before it is certain that it isn't there: by its nonce at
// first, and after that by looking in the channel.

/** The next try after no usable answer: longer each time. A rate limit names its own time. */
const RETRY_AFTER_MS = 15_000;
const RETRY_MAX_MS = 5 * 60_000;
/** At least this long until the next try, also when Discord names a shorter time. */
const RETRY_MIN_MS = 1_000;
/** How long a channel is left alone once Discord said that the bot may not post there. Too many of those answers get our address blocked. */
const PAUSE_MS = 15 * 60_000;
/** Discord knows a nonce for "a few minutes" and doesn't say how many. */
const NONCE_IS_KNOWN_FOR_MS = 3 * 60_000;
/** A post that can no longer go out is still looked for this long, because it may be there. */
const LOOK_FOR_MS = 24 * 60 * 60_000;
/** A try that was due longer ago than this is no news, such as one from before the bot came back to a server. */
const GIVEN_UP_IS_NEWS_MS = 15 * 60_000;

/** One claimed post: where it goes, and which row it is. */
export interface ClaimedPost extends PostPlace {
  /** The row's primary key. The same row always gives the same nonce, so a second try never posts twice. */
  rowId: readonly string[];
  /** The tries since we last knew that it isn't in Discord, with this one. */
  attempts: number;
  /** When the first of those was. */
  firstTriedAt: string;
  /** When this one was due. */
  dueAt: string;
  /** From then on nobody wants it any more. */
  until: Date;
  /** A line of this message that no other one has. Needed for one without components. */
  says?: string;
  urgency: Urgency;
  /** Whether the servers that follow the channel get it too. Only counts in an announcement channel. */
  sendToFollowers?: boolean;
}

/** What to write in the row, with the queries of its table. */
export interface PostRow {
  sent(messageId: string): Promise<unknown>;
  /** No answer: it may be in Discord. */
  retryAt(at: Date): Promise<unknown>;
  /** It certainly isn't in Discord, and may go out from then on. */
  notThere(at: Date): Promise<unknown>;
  failed(): Promise<unknown>;
}

/**
 * - sent: it is in Discord and the row holds the message id.
 * - later: the row is given back, and the claim function hands it out again.
 *   After no answer or a rate limit, and also while the bot can't use the
 *   channel: the dashboard says why, and it goes out once that is fixed.
 * - failed: Discord doesn't take it, or it is too late. The row is closed and the dashboard says why.
 */
export type PostOutcome = "sent" | "later" | "failed";

type ChannelOfFeature = Pick<PostPlace, "guildId" | "feature" | "channelId">;

/** A channel that is left alone for a while, and why. */
interface Pause {
  until: Date;
  problem: "missing_permission" | "channel_gone";
}

// Per channel, so one that is closed to the bot doesn't hold up the others of
// that server. In memory: after a restart it takes one more refusal.
const paused = new TtlCache<Pause>({ ttlMs: PAUSE_MS, maxEntries: 10_000 });
const pauseKey = ({ guildId, feature, channelId }: ChannelOfFeature) => `${guildId}:${feature}:${channelId}`;

/** Set when Discord refused this feature in this channel in the last 15 minutes. */
export const pauseOf = (channel: ChannelOfFeature): Pause | null => paused.get(pauseKey(channel)) ?? null;

/** The channels where the last post got no answer. */
const unanswered = new TtlCache<true>({ ttlMs: PAUSE_MS, maxEntries: 10_000 });

/**
 * Whether this feature's last post in this channel still waits for an answer of
 * Discord. For a feature whose posts have an order: the next one would get
 * ahead of it.
 */
export const isWaitingForDiscord = (channel: ChannelOfFeature): boolean => unanswered.get(pauseKey(channel)) === true;

type Refusal = Exclude<PostingProblem, "not_sent">;

/** What an error of Discord says about the post, or null when it says nothing about it: try again later. */
export function problemOf(error: DiscordApiError): Refusal | null {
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
function retryTime(error: DiscordApiError, firstTriedAt: string): Date {
  const waitMs =
    error instanceof DiscordRateLimitError
      ? Math.max(error.retryAfterSeconds * 1000, RETRY_MIN_MS)
      : Math.min(Math.max((Date.now() - Date.parse(firstTriedAt)) / 3, RETRY_AFTER_MS), RETRY_MAX_MS);
  return new Date(Date.now() + waitMs);
}

/** Discord refused a post or an edit: a problem on the dashboard, and a pause for a channel the bot can't use. */
export async function postingRefused(place: PostPlace, problem: Refusal, error: DiscordApiError): Promise<void> {
  if (problem === "message_refused") {
    // Nothing the streamer can see or change: what we sent wasn't right.
    reportError(error, "discord-servers.message-refused", { guildId: place.guildId, feature: place.feature });
  } else {
    paused.set(pauseKey(place), { until: new Date(Date.now() + PAUSE_MS), problem });
  }
  await reportPostingProblem(place, problem);
}

/** Says on the dashboard that a post was given up, unless that is about a time long gone or the dashboard says why already. */
export async function reportNotSent(post: ClaimedPost): Promise<void> {
  if (Date.now() - Date.parse(post.dueAt) < GIVEN_UP_IS_NEWS_MS) await reportPostingProblem(post, "not_sent");
}

/** Gives the row back for later. */
async function giveBack(row: PostRow, isAbsent: boolean, at: Date): Promise<"later"> {
  await (isAbsent ? row.notThere(at) : row.retryAt(at));
  return "later";
}

/** What Discord's error means for the row and the dashboard. `isAbsent`: the message certainly isn't there. */
async function handleError(post: ClaimedPost, row: PostRow, error: unknown, isAbsent: boolean): Promise<PostOutcome> {
  if (!(error instanceof DiscordApiError)) throw error;
  const problem = problemOf(error);
  if (!problem) {
    unanswered.set(pauseKey(post), true);
    return giveBack(row, false, retryTime(error, post.firstTriedAt));
  }
  unanswered.delete(pauseKey(post));
  const outcome = problem === "message_refused" ? "failed" : "later";
  if (outcome === "failed") await row.failed();
  else await giveBack(row, isAbsent, new Date(Date.now() + PAUSE_MS));
  await postingRefused(post, problem, error);
  return outcome;
}

/** It is in Discord. The row comes first: publishing is extra, and whatever becomes of it the post was sent. */
async function arrived(post: ClaimedPost, row: PostRow, messageId: string): Promise<"sent"> {
  await row.sent(messageId);
  await clearPostingProblems(post);
  if (post.sendToFollowers && (await takeTurn(post.urgency))) {
    await publishToFollowers(post.channelId, messageId).catch((error: unknown) =>
      reportError(error, "discord-servers.publish", { guildId: post.guildId, feature: post.feature }),
    );
  }
  return "sent";
}

/**
 * Where a claimed post is now. "absent": certainly not in Discord, and the row
 * is still the caller's to send, give back or close. For the rest the row is
 * done, as with sendClaimedPost(). "failed" here is a channel that doesn't show
 * enough to tell: then it isn't sent again, because it may be there.
 */
export async function findClaimedPost(post: ClaimedPost, row: PostRow): Promise<PostOutcome | "absent"> {
  if (post.attempts <= 1) return "absent";
  if (Date.now() >= post.until.getTime() + LOOK_FOR_MS) {
    await row.failed();
    return "failed";
  }
  const pause = pauseOf(post);
  if (pause) return giveBack(row, false, pause.until);
  if (!(await takeTurn(post.urgency))) return giveBack(row, false, new Date(Date.now() + RETRY_AFTER_MS));

  let found: string | null;
  try {
    const { guildId, channelId, says } = post;
    const mark = says ? { says } : { componentId: componentIdFor(discordNonce(post.feature, ...post.rowId)) };
    found = await findMessage({ guildId, channelId, since: new Date(post.firstTriedAt) }, mark);
  } catch (error) {
    return handleError(post, row, error, false);
  }
  unanswered.delete(pauseKey(post));
  if (found === null) return "absent";
  if (found === "unknown") {
    await row.failed();
    return "failed";
  }
  return arrived(post, row, found);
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

  const isTooLate = Date.now() >= post.until.getTime();
  let isAbsent = post.attempts <= 1;
  if (!isAbsent && (isTooLate || Date.now() - Date.parse(post.firstTriedAt) >= NONCE_IS_KNOWN_FOR_MS)) {
    const found = await findClaimedPost(post, row);
    if (found === "failed") await reportNotSent(post);
    if (found !== "absent") return found;
    isAbsent = true;
  }
  if (isTooLate) {
    await row.failed();
    await reportNotSent(post);
    return "failed";
  }

  const pause = pauseOf(post);
  if (pause) return giveBack(row, isAbsent, pause.until);
  if (!(await takeTurn(post.urgency))) return giveBack(row, isAbsent, new Date(Date.now() + RETRY_AFTER_MS));

  let messageId: string;
  try {
    const nonce = discordNonce(post.feature, ...post.rowId);
    const body = withComponentId(message, componentIdFor(nonce));
    ({ id: messageId } = await sendDiscordChannelMessage(post.channelId, { ...body, nonce, enforce_nonce: true }));
  } catch (error) {
    // A deleted channel has nothing in it, whatever got through before.
    return handleError(post, row, error, isAbsent || (error instanceof DiscordApiError && error.kind === "gone"));
  }

  unanswered.delete(pauseKey(post));
  return arrived(post, row, messageId);
}

/** For tests. */
export function resetPostingPauses(): void {
  paused.clear();
  unanswered.clear();
}
