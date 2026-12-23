import { TtlCache } from "@repo/ttl-cache";

const MAX_USERS = 20_000;

/**
 * Which event types a streamer has workflows or waiting runs for, kept 30 s.
 * While the database is away the last known answer counts for an hour: the
 * engine checks again and keeps trying for minutes, but an event that is
 * dropped here is gone.
 */
export function createKnownEventTypes(load: (userId: string) => Promise<string[]>, now?: () => number) {
  const fresh = new TtlCache<string[]>({ ttlMs: 30_000, maxEntries: MAX_USERS, now });
  const lastKnown = new TtlCache<string[]>({ ttlMs: 60 * 60_000, maxEntries: MAX_USERS, now });

  return async function eventTypes(userId: string): Promise<readonly string[]> {
    try {
      const types = (await fresh.fetch(userId, () => load(userId))) ?? [];
      lastKnown.set(userId, types);
      return types;
    } catch (error) {
      const known = lastKnown.get(userId);
      if (!known) throw error;
      return known;
    }
  };
}
