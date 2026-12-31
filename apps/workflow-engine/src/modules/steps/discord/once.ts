import { DiscordApiError, DiscordUnavailableError, DiscordWebhookRequestError } from "@repo/discord-api";
import { discordNonce } from "@repo/discord-api/nonce";
import { MaybeDoneError } from "../twitch/errors";
import * as once from "../twitch/once";
import type { StepInput } from "../types";

/**
 * Discord steps that must not happen twice, the way of the Twitch ones
 * (../twitch/once.ts). A message also goes with a nonce: Discord gives the
 * first one back when it is sent again (`sendWithNonce`). That holds for a few
 * minutes only; after that, and for anything without a nonce, a step that may
 * have been done leaves it and says so (MaybeDoneError).
 */

/** How long after the first try a message may be sent again. Discord knows a nonce for "a few minutes". */
const SEND_AGAIN_MS = 3 * 60_000;

/** Whether Discord may have done what was asked although the call failed: no answer, one we can't read, or trouble on its side. */
export function answerLost(error: unknown): boolean {
  if (error instanceof DiscordWebhookRequestError) {
    if (error.status === undefined) return once.mayHaveArrived(undefined, error.code);
    // Not like our bot's calls: on a 503 Discord was too busy to take the post, so it's sent again.
    return error.status !== 503;
  }
  if (!(error instanceof DiscordUnavailableError)) return false;
  if (error.status !== null) return error.status < 400 || error.status >= 500;
  const { cause } = error;
  return once.mayHaveArrived(undefined, cause instanceof Error && "code" in cause ? cause.code : undefined);
}

/** Discord's clear "no". Any other error may come after a change that went through, like our database failing on what follows it. */
export const isNo = (error: unknown): boolean => error instanceof DiscordApiError && !answerLost(error);

type OnceInput = Pick<StepInput<unknown>, "ctx" | "services">;

/** `sendAtMostOnce` for a call to Discord. */
export function sendAtMostOnce<T>(input: OnceInput, send: () => Promise<T>): Promise<T> {
  return once.sendAtMostOnce(input, send, { lost: answerLost, isNo });
}

/**
 * Runs `send` with this step's own nonce, the same on every try. `send` also
 * does what has to follow the message, such as saving it: when that fails, the
 * next try gets the same message back and does it again. Throws MaybeDoneError
 * when it's too late to send again: the message may be there.
 */
export async function sendWithNonce<T>({ ctx, services }: OnceInput, send: (mark: { nonce: string; enforce_nonce: true }) => Promise<T>): Promise<T> {
  const firstSentAt = await services.lostAnswers.get(ctx.idempotencyKey);
  if (firstSentAt !== null && Date.now() - firstSentAt > SEND_AGAIN_MS) throw new MaybeDoneError();
  return once.sendRemembered({ ctx, services }, () => send({ nonce: discordNonce("workflow", ctx.idempotencyKey), enforce_nonce: true }), isNo);
}
