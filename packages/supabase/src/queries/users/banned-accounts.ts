import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "../../types/supabase";

/**
 * Permanent bans (`banned_accounts`, service role only). A row keeps the
 * Twitch id, Discord id, reason and date; `user_id` points at the account
 * until rest-api's purge deletes it 90 days after the ban, and the triggers
 * on auth.identities refuse those ids from then on.
 */

type Client = SupabaseClient<Database>;

/** How long a permanently banned account keeps its data: time for an appeal. */
export const BANNED_ACCOUNT_RETENTION_DAYS = 90;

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

/** Accounts banned before `bannedBefore` whose data hasn't been deleted yet, oldest first. */
export async function listBannedAccountsDueForPurge(client: Client, bannedBefore: Date, limit: number): Promise<string[]> {
  const { data, error } = await client
    .from("banned_accounts")
    .select("user_id")
    .not("user_id", "is", null)
    .lt("banned_at", bannedBefore.toISOString())
    .order("banned_at", { ascending: true })
    .limit(limit);
  if (error) throw error;
  return data.flatMap((row) => (row.user_id ? [row.user_id] : []));
}
