import { getProductAccess, type ProductAccess } from "@repo/supabase/queries/subscriptions/subscriptions";

export const NO_CLOUD_OBS_PLAN = "Your Cloud OBS plan isn't active.";

// The same check as the page gate (requireProductAccess("cloud_obs")), for the
// server actions behind those pages. Without it a revoked user still holds the
// instance id from before and could keep reaching the node.
// canAccess: may see the instance (active, trialing, past_due).
// canInteract: may start or create one (active, trialing).
export function getCloudObsAccess(supabase: Parameters<typeof getProductAccess>[0]): Promise<ProductAccess> {
  return getProductAccess(supabase, "cloud_obs");
}

/**
 * True when the plan's max_instances leaves no room for another instance. A
 * plan that names no limit has room. The database holds new instances to the
 * same limit; this is what lets the launch action say so in plain words.
 */
export function instanceLimitReached(plan: ProductAccess["plan"], instanceCount: number): boolean {
  const max = plan?.limits.max_instances;
  return typeof max === "number" && instanceCount >= max;
}
