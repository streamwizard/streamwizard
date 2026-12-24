import { reportError } from "@repo/sentry";
import { supabase } from "@repo/supabase";
import { getTwitchUserIdByUserId } from "@repo/supabase/queries/users/user";
import { getTwitchScopesByBroadcasterId } from "@repo/supabase/queries/twitch/scopes";
import { TwitchApi } from "@repo/twitch-api";
import { resolveStreamKey, type StreamKeyLookup } from "@/modules/obs-nodes/instances/stream-key-policy";

export type { StreamKeyLookup, StreamKeyReason } from "@/modules/obs-nodes/instances/stream-key-policy";

/**
 * The token's permissions, or null when they aren't known. A failed read is
 * that too: Twitch then decides whether it hands out the key, so the user's OBS
 * doesn't start without one over a check on our side.
 */
async function knownScopes(userId: string, twitchUserId: string): Promise<string[] | null> {
  try {
    return await getTwitchScopesByBroadcasterId(supabase, twitchUserId);
  } catch (error) {
    reportError(error, "obs-nodes.stream-key-scopes", { userId });
    return null;
  }
}

/**
 * A user's Twitch stream key on behalf of a node. Token decryption, the
 * 401-triggered refresh and the refresh log all happen inside @repo/twitch-api.
 */
export async function getStreamKeyForUser(userId: string): Promise<StreamKeyLookup> {
  try {
    const twitchUserId = await getTwitchUserIdByUserId(supabase, userId);
    const scopes = twitchUserId ? await knownScopes(userId, twitchUserId) : null;
    const lookup = await resolveStreamKey({
      twitchUserId,
      scopes,
      fetchKey: () => new TwitchApi(twitchUserId!).streams.getStreamKey(),
    });
    if (lookup.reason !== "granted") {
      console.warn("[nodes] no Twitch stream key for user", { userId, reason: lookup.reason });
    }
    return lookup;
  } catch (err) {
    console.warn("[nodes] failed to fetch Twitch stream key", {
      userId,
      error: (err as Error).message,
    });
    return { key: null, reason: "error" };
  }
}
