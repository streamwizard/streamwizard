import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "../../types/supabase";

export type PlanChangeReason = "granted" | "purchased" | "expired" | "revoked" | "canceled";

export interface PlanChange {
  user_id: string;
  email: string | null;
  /** Null when the plan ended. */
  plan: string | null;
  /** Null when there was none for this product. */
  previous_plan: string | null;
  reason: PlanChangeReason;
}

/**
 * Takes the plan changes nobody was told about yet, at most `limit`. Each is
 * handed out once, also with two callers at the same time, so whoever takes
 * them has to pass them on. What changed a plan doesn't matter: web-admin, a
 * payment provider or an end date that passed. Service role only.
 */
export async function takePlanChanges(client: SupabaseClient<Database>, limit: number): Promise<PlanChange[]> {
  const { data, error } = await client
    .rpc("take_plan_changes", { p_limit: limit })
    // The generator can't know which columns can be null.
    .overrideTypes<PlanChange[], { merge: false }>();
  if (error) throw error;
  return data ?? [];
}
