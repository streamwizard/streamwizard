import { DiscordApiError, DiscordUnavailableError } from "@repo/discord-api";

// Discord blocks an address that gets 10,000 refusals (401, 403 or 429) within
// 10 minutes, and everything we run in Discord shares one. A refusal already
// stops the work in that server for a while; this is the limit on all servers
// together.
//
// One error here is 9 refusals at most: a look at a server asks three things at
// once, and a read tries a short rate limit three times. So one process gets
// 2,700 at most, and the two of a deploy 5,400.

const WINDOW_MS = 10 * 60_000;
const MAX_IN_WINDOW = 300;

let refusedAt: number[] = [];

/** Notes an error of a call to Discord, when it is one that Discord counts. */
export function countRefusal(error: unknown): void {
  if (!(error instanceof DiscordApiError)) return;
  const isBadToken = error instanceof DiscordUnavailableError && error.status === 401;
  if (error.kind === "slow_down" || error.kind === "not_allowed" || isBadToken) refusedAt.push(Date.now());
}

/** Discord refused so much in the last 10 minutes that this process asks it nothing more about roles for now. */
export function hasTooManyRefusals(): boolean {
  const since = Date.now() - WINDOW_MS;
  refusedAt = refusedAt.filter((at) => at > since);
  return refusedAt.length >= MAX_IN_WINDOW;
}

/** For tests. */
export function forgetRefusals(): void {
  refusedAt = [];
}
