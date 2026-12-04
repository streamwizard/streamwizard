import { viewerAvatarSchema } from "@repo/schemas/minecraft/actions";
import { TtlCache } from "@repo/ttl-cache";
import { TwitchApi } from "@repo/twitch-api";

// The redeemer's Twitch profile picture, for actions that show it (the loot
// crate balloon). One Helix /users call with the app token per viewer, cached
// for a few hours; viewers Twitch doesn't return are remembered as missing for
// a while. A slow lookup never holds a redeem up: past the timeout the trigger
// goes out without the picture.

const TTL_MS = 6 * 60 * 60 * 1000;
const MISSING_TTL_MS = 10 * 60 * 1000;
const TIMEOUT_MS = 1500;

/** Looks up a Twitch user's profile picture by user id; undefined when unknown. */
export type AvatarLookup = (userId: string) => Promise<string | undefined>;

export function createAvatarLookup(fetchUrl: (userId: string) => Promise<string | undefined>, timeoutMs = TIMEOUT_MS): AvatarLookup {
  const cache = new TtlCache<string>({ ttlMs: TTL_MS, negativeTtlMs: MISSING_TTL_MS, maxEntries: 5000 });
  return async (userId) => {
    const cached = cache.get(userId);
    if (cached !== undefined) return cached ?? undefined;
    const lookup = fetchUrl(userId).then((url) => {
      const valid = viewerAvatarSchema.safeParse(url).success ? url : undefined;
      cache.set(userId, valid ?? null);
      return valid;
    });
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timeout = new Promise<undefined>((resolve) => {
      timer = setTimeout(() => resolve(undefined), timeoutMs);
    });
    try {
      // A late answer still lands in the cache for the next redeem.
      return await Promise.race([lookup, timeout]);
    } catch {
      return undefined;
    } finally {
      clearTimeout(timer);
      lookup.catch(() => {});
    }
  };
}

export const twitchAvatarLookup = createAvatarLookup(async (userId) => {
  const [user] = await new TwitchApi(null).search.lookupUsers([userId]);
  return user?.profile_image_url || undefined;
});
