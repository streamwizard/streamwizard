import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "../../types/supabase";

/**
 * Users who disconnected StreamWizard on Twitch (`twitch_disconnects`).
 * rest-api's twitch-disconnects job emails them and deletes the account 7 days
 * later, unless they sign in again. Service-role client only.
 */

type Client = SupabaseClient<Database>;

export interface TwitchDisconnect {
  userId: string;
  disconnectedAt: string;
  /** When the email went out. The 7 days start there. */
  notifiedAt: string | null;
  deletionDueAt: string | null;
}

/** Postgres: the row points at a user who doesn't exist. */
const FOREIGN_KEY_VIOLATION = "23503";

/**
 * Records a disconnect. A later one for the same user starts the wait over; the
 * same or an older one changes nothing. False when the account no longer exists.
 */
export async function recordTwitchDisconnect(client: Client, userId: string, disconnectedAt: Date): Promise<boolean> {
  const at = disconnectedAt.toISOString();
  const { error } = await client
    .from("twitch_disconnects")
    .upsert({ user_id: userId, disconnected_at: at }, { onConflict: "user_id", ignoreDuplicates: true });
  if (error?.code === FOREIGN_KEY_VIOLATION) return false;
  if (error) throw error;

  const { error: restartError } = await client
    .from("twitch_disconnects")
    .update({ disconnected_at: at, notified_at: null, deletion_due_at: null })
    .eq("user_id", userId)
    .lt("disconnected_at", at);
  if (restartError) throw restartError;
  return true;
}

/** Every account that waits, longest first. */
export async function listTwitchDisconnects(client: Client, limit: number): Promise<TwitchDisconnect[]> {
  const { data, error } = await client
    .from("twitch_disconnects")
    .select("user_id, disconnected_at, notified_at, deletion_due_at")
    .order("disconnected_at", { ascending: true })
    .limit(limit);
  if (error) throw error;
  return data.map((row) => ({
    userId: row.user_id,
    disconnectedAt: row.disconnected_at,
    notifiedAt: row.notified_at,
    deletionDueAt: row.deletion_due_at,
  }));
}

/** Records that the email was accepted. False when the disconnect is gone or a newer one took its place. */
export async function confirmTwitchDisconnectNotice(
  client: Client,
  disconnect: Pick<TwitchDisconnect, "userId" | "disconnectedAt">,
  notifiedAt: Date,
  deletionDueAt: Date,
): Promise<boolean> {
  const { data, error } = await client
    .from("twitch_disconnects")
    .update({ notified_at: notifiedAt.toISOString(), deletion_due_at: deletionDueAt.toISOString() })
    .eq("user_id", disconnect.userId)
    .eq("disconnected_at", disconnect.disconnectedAt)
    .select("user_id");
  if (error) throw error;
  return data.length > 0;
}

/** Drops a disconnect: the user is back. Leaves a newer one alone. */
export async function clearTwitchDisconnect(
  client: Client,
  disconnect: Pick<TwitchDisconnect, "userId" | "disconnectedAt">,
): Promise<void> {
  const { error } = await client
    .from("twitch_disconnects")
    .delete()
    .eq("user_id", disconnect.userId)
    .eq("disconnected_at", disconnect.disconnectedAt);
  if (error) throw error;
}

/** The email address on the sign-in account. Null without one, or when the account is gone. */
export async function getSignInEmail(client: Client, userId: string): Promise<string | null> {
  const { data, error } = await client.auth.admin.getUserById(userId);
  if (error && error.status !== 404) throw error;
  return data?.user?.email?.trim() || null;
}
