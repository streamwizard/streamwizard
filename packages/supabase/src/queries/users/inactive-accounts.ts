import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "../../types/supabase";

// Inactive account clean-up (privacy policy, section 5): rest-api's
// inactive-accounts job warns an account 30 days before deleting it. See
// supabase/migrations/20261216213000_inactive_account_deletion.sql for what
// counts as activity. Service-role client only.

type DBClient = SupabaseClient<Database>;

export interface InactiveAccount {
  userId: string;
  email: string | null;
  lastActiveAt: string;
  /** Set only while the warning still counts (no activity since). */
  warnedAt: string | null;
  deletionDueAt: string | null;
}

/** Accounts last active before `inactiveBefore`, oldest first. */
export async function listInactiveAccounts(client: DBClient, inactiveBefore: Date, limit: number): Promise<InactiveAccount[]> {
  const { data, error } = await client.rpc("list_inactive_accounts", {
    p_inactive_before: inactiveBefore.toISOString(),
    p_limit: limit,
  });
  if (error) throw error;
  return (data ?? []).map((row) => ({
    userId: row.user_id,
    email: row.email,
    lastActiveAt: row.last_active_at,
    warnedAt: row.warned_at,
    deletionDueAt: row.deletion_due_at,
  }));
}

/** Drops warnings for accounts that were active after being warned. Returns how many went. */
export async function clearStaleInactivityWarnings(client: DBClient): Promise<number> {
  const { data, error } = await client.rpc("clear_stale_inactivity_warnings");
  if (error) throw error;
  return data ?? 0;
}

/**
 * Records the warning before it is sent. Returns false when a row already
 * exists, so two job runs never warn the same account twice.
 */
export async function claimInactivityWarning(
  client: DBClient,
  userId: string,
  warning: { deletionDueAt: Date; emailSent: boolean },
): Promise<boolean> {
  const { data, error } = await client
    .from("account_inactivity_warnings")
    .upsert(
      { user_id: userId, deletion_due_at: warning.deletionDueAt.toISOString(), email_sent: warning.emailSent },
      { onConflict: "user_id", ignoreDuplicates: true },
    )
    .select("user_id");
  if (error) throw error;
  return (data ?? []).length > 0;
}

/** Takes a claimed warning back when the email could not be sent. */
export async function releaseInactivityWarning(client: DBClient, userId: string): Promise<void> {
  const { error } = await client.from("account_inactivity_warnings").delete().eq("user_id", userId);
  if (error) throw error;
}
