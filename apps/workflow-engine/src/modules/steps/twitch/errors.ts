import { describeError, isHttpClientError } from "@repo/sentry/safe-error";
import { isNoTwitchLink } from "@repo/supabase/queries/twitch/tokens";
import { StepError, type StepResult } from "../types";

const RECONNECT = "Reconnect Twitch to use this step.";

/** The HTTP status of a Helix failure, or undefined for anything else (network, our own bug). */
export function helixStatus(error: unknown): number | undefined {
  return isHttpClientError(error) ? (error as { response?: { status?: number } }).response?.status : undefined;
}

/** What Twitch said about a failure ("Missing scope: ..."), or "". For telling cases apart, never for the history. */
export function twitchMessage(error: unknown): string {
  const message = (error as { response?: { data?: { message?: unknown } } }).response?.data?.message;
  return typeof message === "string" ? message : "";
}

/**
 * A 403 that isn't about a missing permission: Twitch doesn't allow this on
 * the channel (not Affiliate, clips off). Reconnecting won't help.
 */
export function isNotAllowed(error: unknown): boolean {
  return helixStatus(error) === 403 && !/scope/i.test(twitchMessage(error));
}

/**
 * Turns a Helix failure into a step outcome. 429 (rate limit, shoutout
 * cooldown) waits for the reset Twitch names; no Twitch link, a 401 or a 403 for
 * a missing permission means the streamer must reconnect Twitch; other 4xx
 * won't get better on retry; 5xx and network errors are retried. A handler
 * that knows what its 403 means says so itself (`isNotAllowed`). The text is
 * what the history shows once the last try failed.
 */
export function twitchFailure(error: unknown, what: string, now: () => number = Date.now): StepResult {
  if (isNoTwitchLink(error)) throw new StepError(RECONNECT, false, { cause: error, note: "reconnect_twitch" });
  if (!isHttpClientError(error)) throw new StepError(`${what} failed.`, true, { cause: error });
  const response = (error as { response?: { status?: number; headers?: Record<string, unknown> } }).response;
  const status = response?.status;
  if (status === 429) {
    const reset = Number(response?.headers?.["ratelimit-reset"]);
    const at = Number.isFinite(reset) && reset > 0 ? reset * 1000 : now() + 60_000;
    return { retryAt: new Date(Math.max(at, now() + 1000)), reason: `Twitch asked us to wait before the ${what.toLowerCase()}.` };
  }
  if (isNotAllowed(error)) {
    throw new StepError(`Twitch doesn't allow the ${what.toLowerCase()} on your channel.`, false, { cause: new Error(describeError(error)) });
  }
  if (status === 401 || status === 403) {
    throw new StepError(RECONNECT, false, { cause: new Error(describeError(error)), note: "reconnect_twitch" });
  }
  if (status !== undefined && status >= 400 && status < 500) {
    throw new StepError(`Twitch refused the ${what.toLowerCase()}.`, false, { cause: new Error(describeError(error)) });
  }
  throw new StepError(`${what} failed.`, true, { cause: new Error(describeError(error)) });
}
