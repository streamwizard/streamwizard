import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "../../types/supabase";

/**
 * Accounts that objected to analytics (`analytics_opt_outs`). The warehouse
 * views skip them in SQL; server-side tracking asks here before it sends.
 * Service role only: the table has RLS on and no policies.
 */
export async function isAnalyticsOptedOut(client: SupabaseClient<Database>, userId: string): Promise<boolean> {
  const { data, error } = await client
    .from("analytics_opt_outs")
    .select("user_id")
    .eq("user_id", userId)
    .maybeSingle();
  if (error) throw error;
  return data !== null;
}
