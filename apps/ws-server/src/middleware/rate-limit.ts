import { MissLimiter } from "@repo/ttl-cache/miss-limiter";
import { createWindowLimit } from "@repo/ttl-cache/window-limit";
import { MAX_BAD_TOKENS_PER_MINUTE, MAX_DIALS_PER_MINUTE } from "@/lib/limits";

// Both count per address in a fixed minute; entries expire lazily, so no sweep timer.
const window = { windowMs: 60_000, maxEntries: 50_000 };
const overDialLimit = createWindowLimit({ limit: MAX_DIALS_PER_MINUTE, ...window });
const badTokens = new MissLimiter({ limit: MAX_BAD_TOKENS_PER_MINUTE, ...window });

/** Counts one subscriber dial from an address, and says whether that address has to wait. */
export function isRateLimited(address: string): boolean {
  return overDialLimit(address) || badTokens.isBlocked(address);
}

/** A dial whose token was missing or didn't work. */
export function recordBadToken(address: string): void {
  badTokens.recordMiss(address);
}
