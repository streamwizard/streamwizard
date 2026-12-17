import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "../../types/supabase";

type DBClient = SupabaseClient<Database>;

export type WorkflowPlanLimits = Database["public"]["Tables"]["workflow_plan_limits"]["Row"];

/**
 * A user's workflow limits: the most generous of their active plans, or the
 * free row. Service role only (the RPC isn't granted to users).
 */
export async function getWorkflowLimitsForUser(client: DBClient, userId: string): Promise<WorkflowPlanLimits> {
  const { data, error } = await client.rpc("workflow_limits_for_user", { p_user_id: userId }).single();
  if (error) throw new Error(`Couldn't load workflow limits: ${error.message}`);
  return data;
}
