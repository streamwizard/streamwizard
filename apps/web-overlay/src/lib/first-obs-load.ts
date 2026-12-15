import { TtlCache } from "@repo/ttl-cache";

interface FirstObsLoadDeps {
  // Whether any of the account's overlays has loaded in OBS before.
  hasLoadedBefore: (userId: string) => Promise<boolean>;
  onError: (error: unknown) => void;
}

/**
 * Spots an account's first overlay load in OBS: the moment StreamWizard is on
 * their stream, which PostHog records as `overlay_went_live`.
 *
 * Ask before the load is written (afterwards every account has loaded
 * before), and call `markLive` once it was written and reported. Accounts
 * known to be live are remembered, so a streamer's later loads cost no query.
 * A failed lookup answers "not first": a missed milestone beats a repeated one.
 */
export function createFirstObsLoadCheck({ hasLoadedBefore, onError }: FirstObsLoadDeps) {
  // Bounded like the route's other caches; an evicted account costs one query.
  const live = new TtlCache<true>({ ttlMs: 60 * 60_000, maxEntries: 5000 });

  return {
    async isFirst(userId: string): Promise<boolean> {
      if (live.get(userId)) return false;
      try {
        if (await hasLoadedBefore(userId)) {
          live.set(userId, true);
          return false;
        }
        return true;
      } catch (error) {
        onError(error);
        return false;
      }
    },
    markLive(userId: string): void {
      live.set(userId, true);
    },
  };
}
