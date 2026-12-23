import { createWindowLimit } from "@repo/ttl-cache/window-limit";

const RATE_LIMIT = 20;
const RATE_WINDOW_MS = 60_000;

// Fixed window from the first attempt; entries expire lazily, so no sweep timer.
const overLimit = createWindowLimit({ limit: RATE_LIMIT, windowMs: RATE_WINDOW_MS, maxEntries: 50_000 });

/**
 * Pre-auth upgrade limiter, RATE_LIMIT per window per role and IP. Roles get
 * separate budgets so a burst of browser-source reconnects (a ws-server restart
 * reconnects every subscriber at once) can't lock out the publisher.
 */
export function isRateLimited(role: "publisher" | "subscriber", ip: string): boolean {
  return overLimit(`${role}:${ip}`);
}
