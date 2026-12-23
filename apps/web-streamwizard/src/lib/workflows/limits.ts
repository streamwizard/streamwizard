import "server-only";
import { supabaseAdmin } from "@repo/supabase/next/admin";
import { usersWithActiveSubscription } from "@repo/supabase/queries/subscriptions/subscriptions";
import { getWorkflowLimitsForUser } from "@repo/supabase/queries/workflows/plan-limits";
import { STEP_PRODUCTS } from "@repo/workflows/catalog/types";

/**
 * The signed-in user's workflow plan limits. `workflow_limits_for_user` takes
 * any user id, so only the service role may run it; call this only after
 * `getAuthContext()` / `tryAuthContext()`, with that context's user id.
 */
export function loadWorkflowLimits(userId: string) {
  return getWorkflowLimitsForUser(supabaseAdmin, userId);
}

/** The paid products some steps need ("cloud_obs") that this user has: the same check the engine does. Same rule for who may call it. */
export async function loadStepProducts(userId: string): Promise<string[]> {
  const owned = await Promise.all(
    Object.keys(STEP_PRODUCTS).map(async (product) => ((await usersWithActiveSubscription(supabaseAdmin, [userId], product)).has(userId) ? [product] : [])),
  );
  return owned.flat();
}
