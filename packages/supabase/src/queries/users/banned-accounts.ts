import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "../../types/supabase";

/**
 * Permanent bans (`banned_accounts`, service role only). A row keeps the
 * Twitch id, Discord id, reason and date; `user_id` points at the account
 * until rest-api's banned-accounts job deletes it. That is 90 days after the
 * row was written (purge_due_at, set by the database), and the triggers on
 * auth.identities refuse those ids from then on.
 *
 * The database also lists every sign-in identity of the account under the
 * record (`banned_identities`, provider and id only) when the row is written,
 * and removes the list with the row. Nothing here writes that table.
 */

type Client = SupabaseClient<Database>;

export interface PermanentBan {
  userId: string;
  twitchUserId: string | null;
  discordUserId: string | null;
  reason: string;
}

/** Records a permanent ban, replacing an earlier row for the same account. */
export async function recordPermanentBan(client: Client, ban: PermanentBan): Promise<void> {
  const { error: clearError } = await client.from("banned_accounts").delete().eq("user_id", ban.userId);
  if (clearError) throw clearError;
  const { error } = await client.from("banned_accounts").insert({
    user_id: ban.userId,
    twitch_user_id: ban.twitchUserId,
    discord_user_id: ban.discordUserId,
    reason: ban.reason,
  });
  if (error) throw error;
}

/** Lifts the ban record for an account that still exists. */
export async function removePermanentBan(client: Client, userId: string): Promise<void> {
  const { error } = await client.from("banned_accounts").delete().eq("user_id", userId);
  if (error) throw error;
}

/** Accounts whose 90 days have passed and whose ban still stands, longest due first. */
export async function listBannedAccountsDue(client: Client, limit: number): Promise<string[]> {
  const { data, error } = await client.rpc("list_banned_accounts_due", { p_limit: limit });
  if (error) throw error;
  return (data ?? []).map((row) => row.user_id);
}

/**
 * Who of these users is permanently banned right now. A record can outlive its
 * ban, so the sign-in account decides. Throws when either lookup fails: an
 * answer that is only half known could take a paying user for banned.
 */
export async function listBannedUserIds(client: Client, userIds: string[]): Promise<Set<string>> {
  const { data, error } = await client.from("banned_accounts").select("user_id").in("user_id", userIds);
  if (error) throw error;
  const recorded = data.flatMap((row) => row.user_id ?? []);
  const banned = await Promise.all(
    recorded.map(async (userId) => {
      const auth = await client.auth.admin.getUserById(userId);
      if (auth.error && auth.error.status !== 404) throw auth.error;
      const until = auth.data.user?.banned_until;
      return !!until && Date.parse(until) > Date.now();
    }),
  );
  return new Set(recorded.filter((_, index) => banned[index]));
}

/** The check right before a deletion: still permanently banned, and the 90 days have passed. */
export async function isBannedAccountDue(client: Client, userId: string): Promise<boolean> {
  const { data, error } = await client.rpc("banned_account_is_due", { p_user_id: userId });
  if (error) throw error;
  return data ?? false;
}
