import { TtlCache } from "./index";

export interface WindowLimitOptions {
  /** Calls allowed per key inside one window. */
  limit: number;
  windowMs: number;
  maxEntries?: number;
  /** Injectable clock. Tests advance this instead of sleeping. */
  now?: () => number;
}

/**
 * A request limit per key. Each call counts, and answers true once the key has
 * gone past `limit` in its window.
 *
 * Fixed window from the first call. In-memory and per process: N instances
 * allow N times the limit. To count only failed lookups, use MissLimiter.
 */
export function createWindowLimit({ limit, windowMs, maxEntries, now }: WindowLimitOptions): (key: string) => boolean {
  const counts = new TtlCache<{ count: number }>({ ttlMs: windowMs, maxEntries, now });
  return (key) => {
    const entry = counts.get(key);
    if (!entry) {
      counts.set(key, { count: 1 });
      return limit < 1;
    }
    entry.count++;
    return entry.count > limit;
  };
}
