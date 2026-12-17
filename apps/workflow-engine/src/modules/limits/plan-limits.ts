import { getWorkflowLimitsForUser, type WorkflowPlanLimits } from "@repo/supabase/queries/workflows/plan-limits";
import { TtlCache } from "@repo/ttl-cache";
import type { DBClient } from "@/types/db";

/**
 * Plan limits per user, cached for a minute: they change only when a plan
 * changes, and the intake reads them for every matching event.
 */
export function createPlanLimits(client: DBClient) {
  const cache = new TtlCache<WorkflowPlanLimits>({ ttlMs: 60_000, maxEntries: 5000 });
  return {
    async forUser(userId: string): Promise<WorkflowPlanLimits> {
      const limits = await cache.fetch(userId, () => getWorkflowLimitsForUser(client, userId));
      if (!limits) throw new Error("workflow limits lookup returned nothing");
      return limits;
    },
  };
}

export type PlanLimits = ReturnType<typeof createPlanLimits>;
