import { describeError, isHttpClientError } from "@repo/sentry/safe-error";
import { StepError, type StepResult } from "../types";

/** The HTTP status of a Helix failure, or undefined for anything else (network, our own bug). */
export function helixStatus(error: unknown): number | undefined {
  return isHttpClientError(error) ? (error as { response?: { status?: number } }).response?.status : undefined;
}

/** Whether a 401 is about the login (token or scope), for endpoints that also answer 401 for something else. */
export function isLoginRefused(error: unknown): boolean {
  const message = (error as { response?: { data?: { message?: unknown } } }).response?.data?.message;
  return helixStatus(error) === 401 && typeof message === "string" && /oauth token|missing scope/i.test(message);
}

/**
 * Turns a Helix failure into a step outcome. 429 (rate limit, shoutout
 * cooldown) waits for the reset Twitch names; 401/403 means the streamer must
 * reconnect Twitch; other 4xx won't get better on retry; 5xx and network
 * errors are retried.
 */
export function twitchFailure(error: unknown, what: string, now: () => number = Date.now): StepResult {
  if (!isHttpClientError(error)) throw new StepError(`${what} failed.`, true, { cause: error });
  const response = (error as { response?: { status?: number; headers?: Record<string, unknown> } }).response;
  const status = response?.status;
  if (status === 429) {
    const reset = Number(response?.headers?.["ratelimit-reset"]);
    const at = Number.isFinite(reset) && reset > 0 ? reset * 1000 : now() + 60_000;
    return { retryAt: new Date(Math.max(at, now() + 1000)), reason: `Twitch asked us to wait before the ${what.toLowerCase()}.` };
  }
  if (status === 401 || status === 403) {
    throw new StepError("Reconnect Twitch to use this step.", false, { cause: new Error(describeError(error)), note: "reconnect_twitch" });
  }
  if (status !== undefined && status >= 400 && status < 500) {
    throw new StepError(`Twitch refused the ${what.toLowerCase()}.`, false, { cause: new Error(describeError(error)) });
  }
  throw new StepError(`${what} failed. Trying again.`, true, { cause: new Error(describeError(error)) });
}
