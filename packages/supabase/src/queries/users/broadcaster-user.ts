import type { SupabaseClient } from "@supabase/supabase-js";
import { reportError } from "@repo/sentry";
import { createReportThrottle, errorFingerprint } from "@repo/sentry/throttle";
import { TtlCache } from "@repo/ttl-cache";
import type { Database } from "../../types/supabase";
import { getTwitchIntegrationByBroadcasterId } from "./user";

type DBClient = SupabaseClient<Database>;

const SECOND = 1000;
const MINUTE = 60 * SECOND;
const HOUR = 60 * MINUTE;
const MAX_CHANNELS = 20_000;

/**
 * broadcaster_user_id (Twitch) → supabase user_id.
 *
 * Cached because it sits on the path of every single EventSub event, chat
 * included, and the mapping almost never changes. The TTL is what keeps
 * "almost" honest: a streamer who reconnects Twitch under a different account
 * would otherwise keep the stale mapping until the process restarts, and a
 * mis-mapping now writes state to the wrong user's row rather than merely
 * misrouting an overlay event.
 */
const userIds = new TtlCache<string>({ ttlMs: 10 * MINUTE, negativeTtlMs: 0, maxEntries: MAX_CHANNELS });

/**
 * The last answer the database gave, for when it can't be asked. Reconnecting
 * under a different account goes through that same database, so the mapping
 * can't have changed while it was away.
 */
const lastKnown = new TtlCache<string>({ ttlMs: 24 * HOUR, maxEntries: MAX_CHANNELS });

/** After a failed lookup, the last known answer is used this long before asking again. */
const RETRY_AFTER_MS = 30 * SECOND;

// A lookup fails for every channel at once. Report the first, then once an
// hour per error.
const allowReport = createReportThrottle({ intervalMs: HOUR });

async function lookupUserId(client: DBClient, broadcasterId: string): Promise<string | null> {
  const { data, error } = await getTwitchIntegrationByBroadcasterId(client, broadcasterId);
  if (error) throw error;
  if (data) lastKnown.set(broadcasterId, data.user_id);
  else lastKnown.delete(broadcasterId);
  return data?.user_id ?? null;
}

/**
 * Whose channel this is, for code that gets events by broadcaster id (service
 * role). Null when no account has this broadcaster. Throws when that can't be
 * read and was never known: that isn't "no account", so ask again or report it.
 */
export async function resolveBroadcasterUserId(client: DBClient, broadcasterId: string): Promise<string | null> {
  try {
    return await userIds.fetch(broadcasterId, () => lookupUserId(client, broadcasterId));
  } catch (error) {
    const userId = lastKnown.get(broadcasterId);
    if (!userId) throw error;
    userIds.set(broadcasterId, userId, { ttlMs: RETRY_AFTER_MS });
    if (allowReport(errorFingerprint(error))) reportError(error, "broadcaster-user.lookup", { userId });
    return userId;
  }
}

/** Test hook: forget every cached mapping. */
export function resetBroadcasterUserIds(): void {
  userIds.clear();
  lastKnown.clear();
}
