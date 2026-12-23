import { isHttpClientError } from "@repo/sentry/safe-error";
import type { StepInput, StepResult } from "../types";
import { helixStatus } from "./errors";

/**
 * Steps that must not happen twice. When the connection breaks or times out,
 * Twitch may have done the work without us hearing it. A step that can look
 * it up does so before it tries again (`sendOnce`); one that Twitch refuses
 * to do twice may just be sent again (`sendAgain`); any other leaves it and
 * says so (`MAYBE_DONE`).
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

/** For a step that can't be asked about afterwards. */
export function maybeDone(who: string): StepResult {
  return { skip: `${who} didn't answer, so this may not have happened. We didn't try again, to keep it from happening twice.` };
}

export const MAYBE_DONE = maybeDone("Twitch");

/** Whether an earlier try of this step got no answer, so what it asked for may be done already. */
export async function answerWasLost({ ctx, services }: OnceInput): Promise<boolean> {
  return (await services.lostAnswers.get(ctx.idempotencyKey)) !== null;
}

/**
 * Sends something that does no harm when it's sent twice, and remembers a lost
 * answer for the next try (`answerWasLost`). `alreadyDone`: the statuses
 * Twitch refuses a second time with. After a lost answer such a refusal means
 * the first try worked, so it isn't an error.
 */
export async function sendAgain(input: OnceInput, send: () => Promise<unknown>, ...alreadyDone: number[]): Promise<void> {
  const lost = await answerWasLost(input);
  try {
    await send();
  } catch (error) {
    const status = helixStatus(error);
    if (lost && status !== undefined && alreadyDone.includes(status)) return;
    if (answerLost(error)) await input.services.lostAnswers.save(input.ctx.idempotencyKey, Date.now());
    throw error;
  }
}

/**
 * Sends, unless an earlier try of this step whose answer got lost did get
 * through: `find` looks for that one, given when it was sent. The retry comes
 * a few seconds later, so what was sent has had time to show up.
 */
export async function sendOnce<T>(
  { ctx, services }: OnceInput,
  { find, send }: { find(sentAt: number): Promise<T | null>; send(): Promise<T> },
): Promise<T> {
  const lostAt = await services.lostAnswers.get(ctx.idempotencyKey);
  const found = lostAt === null ? null : await find(lostAt);
  if (found !== null) return found;
  const sentAt = Date.now();
  try {
    return await send();
  } catch (error) {
    if (answerLost(error)) await services.lostAnswers.save(ctx.idempotencyKey, lostAt ?? sentAt);
    throw error;
  }
}

/** Room for our clock and Twitch's to differ. */
const CLOCK_SLACK_MS = 10_000;

/** Whether the channel's newest poll or prediction is the one sent at `sentAt`. */
export function isTheOneSent(latest: { title: string }, startedAt: string, title: string, sentAt: number): boolean {
  return latest.title.trim() === title.trim() && Date.parse(startedAt) >= sentAt - CLOCK_SLACK_MS;
}
