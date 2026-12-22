import type { SupabaseClient } from "@supabase/supabase-js";
import { reportError } from "@repo/sentry";
import { TtlCache } from "@repo/ttl-cache";
import type { Database } from "../../types/supabase";

type DBClient = SupabaseClient<Database>;

// Sentry identifies a person only by their StreamWizard user id, never by a
// Twitch id. Code that only has the broadcaster id reports through here: the
// id is mapped to the user once (cached, since a failing handler reports on
// every event) and dropped when no account has it.
const userIds = new TtlCache<string>({ ttlMs: 10 * 60_000, maxEntries: 5000 });

async function lookupUserId(client: DBClient, broadcasterId: string): Promise<string | null> {
  const { data, error } = await client
    .from("integrations_twitch")
    .select("user_id")
    .eq("twitch_user_id", broadcasterId)
    .maybeSingle();
  if (error) throw error;
  return data?.user_id ?? null;
}

/** The StreamWizard user id for a Twitch broadcaster id, or null. Never throws. */
export async function userIdForBroadcaster(client: DBClient, broadcasterId: string): Promise<string | null> {
  try {
    return await userIds.fetch(broadcasterId, () => lookupUserId(client, broadcasterId));
  } catch {
    return null;
  }
}

/**
 * reportError for code that knows the broadcaster but not the user. The
 * report carries `userId` when the broadcaster has an account, and nothing
 * about them otherwise. Fire and forget: never throws.
 */
export function reportBroadcasterError(
  client: DBClient,
  error: unknown,
  context: string,
  broadcasterId: string,
  extra?: Record<string, unknown>,
): void {
  void userIdForBroadcaster(client, broadcasterId).then((userId) =>
    reportError(error, context, userId ? { ...extra, userId } : extra),
  );
}

/** Test hook: forget every cached mapping. */
export function resetBroadcasterUserIds(): void {
  userIds.clear();
}
