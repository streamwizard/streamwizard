import { describeError, isHttpClientError } from "@repo/sentry/safe-error";
import { isNoTwitchLink } from "@repo/supabase/queries/twitch/tokens";
import { StepError, type StepResult } from "../types";

/** What was asked may be done already, and there's nobody to ask (`sendAtMostOnce`, once.ts). */
export class MaybeDoneError extends Error {
  constructor(options?: ErrorOptions) {
    super("This may have been done already", options);
    this.name = "MaybeDoneError";
  }
}

/** What a step says then. */
export function maybeDone(who: string): StepResult {
  return { skip: `${who} didn't answer, so this may not have happened. We didn't try again, to keep it from happening twice.` };
}

const RECONNECT = "Reconnect Twitch to use this step.";

/** The HTTP status of a Helix failure, or undefined for anything else (network, our own bug). */
export function helixStatus(error: unknown): number | undefined {
  return isHttpClientError(error) ? (error as { response?: { status?: number } }).response?.status : undefined;
}

/** Whether a 401 is about the login (token or scope), for endpoints that also answer 401 for something else. */
export function isLoginRefused(error: unknown): boolean {
  const message = (error as { response?: { data?: { message?: unknown } } }).response?.data?.message;
  return helixStatus(error) === 401 && typeof message === "string" && /oauth token|missing scope/i.test(message);
}

/** How long to wait on a 429 that names no useful reset. */
const COOLDOWN_WAIT_MS = 60_000;

/** The general request limit is used up: its `ratelimit-reset` says when there's room again. */
function outOfRequests(error: unknown): boolean {
  const headers = (error as { response?: { headers?: Record<string, unknown> } }).response?.headers;
  return Number(headers?.["ratelimit-remaining"] ?? 1) === 0;
}

/**
 * A 429 with requests left is a limit of this one action (a shoutout every 2
 * minutes, no snoozes left). The reset header isn't about that.
 */
export function isCooldown(error: unknown): boolean {
  return helixStatus(error) === 429 && !outOfRequests(error);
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
 * Turns a Helix failure into a step outcome. What may be done already isn't
 * tried again and says so. 429 waits: until the reset
 * Twitch names when the general limit is used up, else a minute; no Twitch link, a 401 or a 403 for
 * a missing permission means the streamer must reconnect Twitch; a 409 is two
 * requests that got in each other's way, and Twitch asks to try again; other
 * 4xx won't get better on retry; 5xx and network errors are retried. A handler
 * that knows what its 403 means says so itself (`isNotAllowed`), and one whose
 * 400 is an everyday no (a mod, a poll already running) skips. The text is
 * what the history shows once the last try failed.
 */
export function twitchFailure(error: unknown, what: string, now: () => number = Date.now): StepResult {
  if (error instanceof MaybeDoneError) return maybeDone("Twitch");
  if (isNoTwitchLink(error)) throw new StepError(RECONNECT, false, { cause: error, note: "reconnect_twitch" });
  if (!isHttpClientError(error)) throw new StepError(`${what} failed.`, true, { cause: error });
  const response = (error as { response?: { status?: number; headers?: Record<string, unknown> } }).response;
  const status = response?.status;
  if (status === 429) {
    const reset = outOfRequests(error) ? Number(response?.headers?.["ratelimit-reset"]) : 0;
    const at = Number.isFinite(reset) && reset > 0 ? reset * 1000 : now() + COOLDOWN_WAIT_MS;
    return { retryAt: new Date(Math.max(at, now() + 1000)), reason: `Twitch asked us to wait before the ${what.toLowerCase()}.` };
  }
  if (isNotAllowed(error)) {
    throw new StepError(`Twitch doesn't allow the ${what.toLowerCase()} on your channel.`, false, { cause: new Error(describeError(error)) });
  }
  if (status === 401 || status === 403) {
    throw new StepError(RECONNECT, false, { cause: new Error(describeError(error)), note: "reconnect_twitch" });
  }
  if (status !== undefined && status >= 400 && status < 500 && status !== 409) {
    throw new StepError(`Twitch refused the ${what.toLowerCase()}.`, false, { cause: new Error(describeError(error)) });
  }
  throw new StepError(`${what} failed.`, true, { cause: new Error(describeError(error)) });
}
