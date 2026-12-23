import "server-only";
import { createWindowLimit } from "@repo/ttl-cache/window-limit";
import { ActionError } from "@/lib/action-error";

/**
 * Limits on Twitch lookups that run on the app token. That token has one budget
 * for every service, 800 requests a minute, and live events, stream state and
 * overlays need it as well. All limits are per process.
 */
const MINUTE_MS = 60_000;

/** A search box asks once per pause in the typing, so a minute of fast typing stays under this. */
const LOOKUPS_PER_USER = 60;
/** Lookups of everyone together. With the 120 of web-overlay, more than half of the budget is left. */
const LOOKUPS_TOGETHER = 240;
/**
 * Everything an editor or deck asks for: a canvas with 20 widgets takes about 40
 * requests to open, and one streamer can have a few of them open.
 */
const ASSET_REQUESTS_PER_USER = 240;

const createLimits = () => ({
  userLookedUpTooMuch: createWindowLimit({ limit: LOOKUPS_PER_USER, windowMs: MINUTE_MS }),
  sharedLookupsSpent: createWindowLimit({ limit: LOOKUPS_TOGETHER, windowMs: MINUTE_MS, maxEntries: 1 }),
  askedTooManyAssets: createWindowLimit({ limit: ASSET_REQUESTS_PER_USER, windowMs: MINUTE_MS }),
  askedTooManyUsers: createWindowLimit({ limit: LOOKUPS_PER_USER, windowMs: MINUTE_MS }),
});
let limits = createLimits();

/** Only for tests: the counters start again. */
export function resetLookupLimits(): void {
  limits = createLimits();
}

/** Takes one lookup from the part of the shared budget that lookups may use. False: it is spent for this minute. */
export function takeSharedLookup(): boolean {
  return !limits.sharedLookupsSpent("all");
}

/**
 * Counts one search or lookup of this user, which asks Twitch `requests` times.
 * The message to show when it is one too many, or null to go on.
 */
export function refuseLookup(userId: string, requests = 1): string | null {
  // First the user's own limit, so a refused search takes nothing from the others.
  if (limits.userLookedUpTooMuch(userId)) return "That's a lot of searching for one minute. Take a breather and try again in a bit.";
  for (let n = 0; n < requests; n++) {
    if (!takeSharedLookup()) return "Everyone is searching Twitch at once. Try again in a minute.";
  }
  return null;
}

/** The same count, for code that shows the message of an ActionError. */
export function countLookup(userId: string, requests?: number): void {
  const refusal = refuseLookup(userId, requests);
  if (refusal) throw new ActionError(refusal);
}

export const isAssetRequestLimited = (userId: string) => limits.askedTooManyAssets(userId);
/** `users` takes ids from the caller, so it has a lower limit than the rest of the asset route. */
export const isUsersLookupLimited = (userId: string) => limits.askedTooManyUsers(userId);
