import "server-only";
import { supabaseAdmin } from "@repo/supabase/next/admin";
import { getWorkflowLimitsForUser } from "@repo/supabase/queries/workflows/plan-limits";

/**
 * The signed-in user's workflow plan limits. `workflow_limits_for_user` takes
 * any user id, so only the service role may run it; call this only after
 * `getAuthContext()` / `tryAuthContext()`, with that context's user id.
 */
export function loadWorkflowLimits(userId: string) {
  return getWorkflowLimitsForUser(supabaseAdmin, userId);
}
