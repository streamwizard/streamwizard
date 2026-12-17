import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "../../types/supabase";

type DBClient = SupabaseClient<Database>;

export type WorkflowTrigger = Database["public"]["Tables"]["workflow_triggers"]["Row"];

export type ActiveWorkflowTrigger = Pick<WorkflowTrigger, "workflow_id" | "trigger_type" | "config"> & {
  version: number;
};

/**
 * The switched-on workflows of one user that listen to one neutral event, with
 * the version each would start on. Read by the engine's intake for every
 * matching event (cached there).
 */
export async function listActiveTriggers(
  client: DBClient,
  userId: string,
  eventType: string,
): Promise<ActiveWorkflowTrigger[]> {
  const { data, error } = await client
    .from("workflow_triggers")
    .select("workflow_id, trigger_type, config, workflows!inner(enabled, current_version)")
    .eq("user_id", userId)
    .eq("event_type", eventType)
    .eq("workflows.enabled", true)
    .limit(200);
  if (error) throw new Error(`Couldn't load workflow triggers: ${error.message}`);
  return data.flatMap((row) =>
    row.workflows.current_version === null
      ? []
      : [{ workflow_id: row.workflow_id, trigger_type: row.trigger_type, config: row.config, version: row.workflows.current_version }],
  );
}
