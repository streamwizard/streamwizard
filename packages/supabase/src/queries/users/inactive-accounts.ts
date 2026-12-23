import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "../../types/supabase";

// Inactive account clean-up (privacy policy, section 5): rest-api's
// inactive-accounts job warns an account 30 days before deleting it. See
// supabase/migrations/20261222142000_inactive_account_deletion.sql for what
// counts as activity. Service-role client only.

type DBClient = SupabaseClient<Database>;

export interface InactiveAccount {
  userId: string;
  email: string | null;
  lastActiveAt: string;
  /** When the warning was sent. Set only while it still counts (no activity since). */
  warnedAt: string | null;
  deletionDueAt: string | null;
}

/** Accounts last active before `inactiveBefore`, oldest first. Leaves out accounts with a plan or without an email address. */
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

/** Drops warnings for accounts that were active after being warned or have a plan now. Returns how many went. */
export async function clearStaleInactivityWarnings(client: DBClient): Promise<number> {
  const { data, error } = await client.rpc("clear_stale_inactivity_warnings");
  if (error) throw error;
  return data ?? 0;
}

/**
 * Takes an account before its warning is sent, so two job runs never warn it
 * twice. A claim alone counts for nothing. False when it already has a sent
 * warning or another run just took it.
 */
export async function claimInactivityWarning(client: DBClient, userId: string): Promise<boolean> {
  const { data, error } = await client.rpc("claim_inactivity_warning", { p_user_id: userId });
  if (error) throw error;
  return data ?? false;
}

/** Records that the email provider accepted the warning: the notice period starts now. False when the claim is gone. */
export async function confirmInactivityWarning(client: DBClient, userId: string, deletionDueAt: Date): Promise<boolean> {
  const { data, error } = await client.rpc("confirm_inactivity_warning", {
    p_user_id: userId,
    p_deletion_due_at: deletionDueAt.toISOString(),
  });
  if (error) throw error;
  return data ?? false;
}

/** Gives a claim back when the email could not be sent. Never touches a sent warning. */
export async function releaseInactivityWarning(client: DBClient, userId: string): Promise<void> {
  const { error } = await client.from("account_inactivity_warnings").delete().eq("user_id", userId).is("sent_at", null);
  if (error) throw error;
}

/** The check right before a deletion: warned, notice passed, still inactive since `inactiveBefore`, no plan. */
export async function isInactiveAccountDue(client: DBClient, userId: string, inactiveBefore: Date): Promise<boolean> {
  const { data, error } = await client.rpc("inactive_account_is_due", {
    p_user_id: userId,
    p_inactive_before: inactiveBefore.toISOString(),
  });
  if (error) throw error;
  return data ?? false;
}

/** The latest of an account's sign-up, sign-in, dashboard session and streams, or null when there is no such account. */
export async function getAccountLastActivity(client: DBClient, userId: string): Promise<Date | null> {
  const { data, error } = await client.rpc("account_last_activity", { p_user_id: userId });
  if (error) throw error;
  return data ? new Date(data) : null;
}
