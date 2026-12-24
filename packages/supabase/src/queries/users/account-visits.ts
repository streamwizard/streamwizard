import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "../../types/supabase";

/**
 * Counts a visit to the dashboard. The first one of the day (UTC) answers with
 * the days since the visit before it, null for the first ever. Null when today
 * was already counted, by another tab or another server, or when the account
 * objected to analytics. Service role only.
 */
export async function countAccountVisit(
  client: SupabaseClient<Database>,
  userId: string,
): Promise<{ daysSinceLastVisit: number | null } | null> {
  const { data, error } = await client
    .rpc("count_account_visit", { p_user_id: userId })
    // The generator can't know this column can be null.
    .overrideTypes<{ days_since_last_visit: number | null }[], { merge: false }>();
  if (error) throw error;
  const visit = data?.[0];
  return visit ? { daysSinceLastVisit: visit.days_since_last_visit } : null;
}
