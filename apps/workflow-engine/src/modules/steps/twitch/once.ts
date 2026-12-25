import { isHttpClientError } from "@repo/sentry/safe-error";
import type { StepInput } from "../types";
import { helixStatus, MaybeDoneError, twitchMessage } from "./errors";

/**
 * Steps that must not happen twice. When the connection breaks, when a call
 * takes too long or when this engine stops halfway, Twitch may have done the
 * work without us hearing it. So each of these notes that it sends before it
 * does (`sendRemembered`), and only a clear "no" takes that note back.
 *
 * What the next try does with the note: a step that can look it up does so
 * and only sends again when it isn't there (`sendOnce`); one that Twitch
 * refuses to do twice is just sent again (`sendAgain`); any other leaves it
 * and says so (`sendAtMostOnce`).
 */

type OnceInput = Pick<StepInput<unknown>, "ctx" | "services">;

/** The request never left: there's nothing to have been done. */
const NEVER_SENT: ReadonlySet<unknown> = new Set(["ECONNREFUSED", "ConnectionRefused", "ENOTFOUND", "EAI_AGAIN", "ENETUNREACH", "EHOSTUNREACH"]);

/** Whether a failed request may have done its work: no answer, or a gateway that gave up on one. */
export function mayHaveArrived(status: number | undefined, code: unknown): boolean {
  return status === undefined ? !NEVER_SENT.has(code) : status === 502 || status === 504;
}

/** Whether Twitch may have done what was asked although the call failed. */
export function answerLost(error: unknown): boolean {
  if (!isHttpClientError(error)) return false;
  // Getting a new login comes before the call itself.
  const url = error.config?.url;
  if (typeof url === "string" && url.startsWith("https://id.twitch.tv/")) return false;
  return mayHaveArrived(helixStatus(error), error.code);
}

/** When an earlier try of this step got as far as sending, or null when none did. */
export function firstSentAt({ ctx, services }: OnceInput): Promise<number | null> {
  return services.lostAnswers.get(ctx.idempotencyKey);
}

/** Whether an earlier try got as far as sending, so what it asked for may be done already. */
export async function answerWasLost(input: OnceInput): Promise<boolean> {
  return (await firstSentAt(input)) !== null;
}

/**
 * Runs `send` and keeps when this step first did, from before the call: an
 * engine that stops halfway can't say afterwards whether it was done.
 * `isNo` tells an error that says it wasn't. Only such a "no" to the first
 * try takes the note back: a later one says nothing about the try before it.
 */
export async function sendRemembered<T>({ ctx, services }: OnceInput, send: () => Promise<T>, isNo: (error: unknown) => boolean = (error) => !answerLost(error)): Promise<T> {
  const sentBefore = await services.lostAnswers.get(ctx.idempotencyKey);
  if (sentBefore === null) await services.lostAnswers.save(ctx.idempotencyKey, Date.now());
  try {
    return await send();
  } catch (error) {
    if (sentBefore === null && isNo(error)) await services.lostAnswers.forget(ctx.idempotencyKey);
    throw error;
  }
}

/**
 * Sends something that can't be looked up afterwards and would happen again.
 * Throws MaybeDoneError when an earlier try may have done it, and when this
 * one's answer gets lost: the step then leaves it. `lost` and `isNo` are for a
 * step that asks somewhere else than Twitch.
 */
export async function sendAtMostOnce<T>(
  input: OnceInput,
  send: () => Promise<T>,
  { lost = answerLost, isNo = (error) => !lost(error) }: { lost?(error: unknown): boolean; isNo?(error: unknown): boolean } = {},
): Promise<T> {
  if (await answerWasLost(input)) throw new MaybeDoneError();
  try {
    return await sendRemembered(input, send, isNo);
  } catch (error) {
    throw lost(error) ? new MaybeDoneError({ cause: error }) : error;
  }
}

/** How Twitch says that it's this way already: "is already banned", "is not a VIP". */
const THIS_WAY_ALREADY = /\balready\b|\bnot (an? )?(banned|mod|moderator|vip)\b/i;

/** Whether a refusal gives another reason, like a mod, who can't be banned. */
function refusedForAnother(error: unknown): boolean {
  const message = twitchMessage(error);
  return message !== "" && helixStatus(error) !== 404 && !THIS_WAY_ALREADY.test(message);
}

/**
 * Sends something that does no harm when it's sent twice. `alreadyDone`: the
 * statuses Twitch refuses a second time with. When an earlier try may have
 * done it, such a refusal means that it did, so it isn't an error, unless
 * Twitch says it's for another reason: then the earlier try was refused too.
 */
export async function sendAgain(input: OnceInput, send: () => Promise<unknown>, ...alreadyDone: number[]): Promise<void> {
  const lost = await answerWasLost(input);
  try {
    await sendRemembered(input, send);
  } catch (error) {
    const status = helixStatus(error);
    if (lost && status !== undefined && alreadyDone.includes(status) && !refusedForAnother(error)) return;
    throw error;
  }
}

/**
 * Sends, unless an earlier try of this step did get through: `find` looks for
 * that one, given when it was sent. The retry comes a few seconds later, so
 * what was sent has had time to show up. `isNo` is the one of
 * `sendRemembered`, for a step that asks somewhere else than Twitch.
 */
export async function sendOnce<T>(
  input: OnceInput,
  { find, send, isNo }: { find(sentAt: number): Promise<T | null>; send(): Promise<T>; isNo?(error: unknown): boolean },
): Promise<T> {
  const sentAt = await input.services.lostAnswers.get(input.ctx.idempotencyKey);
  const found = sentAt === null ? null : await find(sentAt);
  return found ?? (await sendRemembered(input, send, isNo));
}

/** Room for our clock and Twitch's to differ. */
const CLOCK_SLACK_MS = 10_000;

/** Whether the channel's newest poll or prediction is the one sent at `sentAt`. */
export function isTheOneSent(latest: { title: string }, startedAt: string, title: string, sentAt: number): boolean {
  return latest.title.trim() === title.trim() && Date.parse(startedAt) >= sentAt - CLOCK_SLACK_MS;
}
