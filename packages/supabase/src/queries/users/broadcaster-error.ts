import type { SupabaseClient } from "@supabase/supabase-js";
import { reportError } from "@repo/sentry";
import type { Database } from "../../types/supabase";
import { resolveBroadcasterUserId } from "./broadcaster-user";

type DBClient = SupabaseClient<Database>;

// Sentry identifies a person only by their StreamWizard user id, never by a
// Twitch id. Code that only has the broadcaster id reports through here: the
// id is mapped to the user and dropped when no account has it.

/** The StreamWizard user id for a Twitch broadcaster id, or null. Never throws, so only for naming someone in a report. */
export async function userIdForBroadcaster(client: DBClient, broadcasterId: string): Promise<string | null> {
  try {
    return await resolveBroadcasterUserId(client, broadcasterId);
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
