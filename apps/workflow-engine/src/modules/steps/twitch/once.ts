import { isHttpClientError } from "@repo/sentry/safe-error";
import type { StepInput, StepResult } from "../types";
import { helixStatus } from "./errors";

/**
 * Steps that must not happen twice. When the connection breaks or times out,
 * Twitch may have done the work without us hearing it. A step that can look
 * it up does so before it tries again (`sendOnce`); one that can't leaves it
 * and says so (`MAYBE_DONE`).
 */

/** The request never left: there's nothing to have been done. */
const NEVER_SENT: ReadonlySet<unknown> = new Set(["ECONNREFUSED", "ConnectionRefused", "ENOTFOUND", "EAI_AGAIN", "ENETUNREACH", "EHOSTUNREACH"]);

/** Whether Twitch may have done what was asked although the call failed: no answer, or a gateway that gave up on one. */
export function answerLost(error: unknown): boolean {
  if (!isHttpClientError(error)) return false;
  const status = helixStatus(error);
  if (status !== undefined) return status === 502 || status === 504;
  // Getting a new login comes before the call itself.
  const url = error.config?.url;
  if (typeof url === "string" && url.startsWith("https://id.twitch.tv/")) return false;
  return !NEVER_SENT.has(error.code);
}

/** For a step Twitch can't be asked about afterwards. */
export const MAYBE_DONE: StepResult = { skip: "Twitch didn't answer, so this may not have happened. We didn't try again, to keep it from happening twice." };

/**
 * Sends, unless an earlier try of this step whose answer got lost did get
 * through: `find` looks for that one, given when it was sent. The retry comes
 * a few seconds later, so what was sent has had time to show up.
 */
export async function sendOnce<T>(
  { ctx, services }: Pick<StepInput<unknown>, "ctx" | "services">,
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
