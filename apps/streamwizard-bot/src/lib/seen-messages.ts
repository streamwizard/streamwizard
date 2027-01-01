import { TtlCache } from "@repo/ttl-cache";

/**
 * Twitch can deliver a chat message more than once (after a reconnect, for
 * example) and asks receivers to ignore ids they have seen. Ten minutes is
 * the age past which it tells receivers to drop a notification anyway.
 */
const SEEN_MS = 10 * 60_000;

/**
 * Remembers which chat messages were handled. Everything that handles chat
 * makes its own, so one never hides a message from another. Kept in memory: a
 * message that comes again after a restart counts as new.
 */
export function createSeenMessages() {
  const seen = new TtlCache<true>({ ttlMs: SEEN_MS, maxEntries: 50_000 });
  return {
    /** True the first time it is asked about a message, and remembers it. */
    isFirst(id: string): boolean {
      if (seen.get(id)) return false;
      seen.set(id, true);
      return true;
    },
    clear: () => seen.clear(),
  };
}
