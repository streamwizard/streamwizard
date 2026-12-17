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

/**
 * One workflow's trigger for a "Try it" or replay run, switched on or not,
 * on its current version. Null when the workflow isn't this user's, has no
 * saved version, or has no trigger yet.
 */
export async function getWorkflowTriggerForTest(
  client: DBClient,
  userId: string,
  workflowId: string,
): Promise<ActiveWorkflowTrigger | null> {
  const { data, error } = await client
    .from("workflow_triggers")
    .select("workflow_id, trigger_type, config, workflows!inner(user_id, current_version)")
    .eq("workflow_id", workflowId)
    .eq("user_id", userId)
    .maybeSingle();
  if (error) throw new Error(`Couldn't load workflow trigger: ${error.message}`);
  if (!data || data.workflows.user_id !== userId || data.workflows.current_version === null) return null;
  return { workflow_id: data.workflow_id, trigger_type: data.trigger_type, config: data.config, version: data.workflows.current_version };
}

/**
 * The neutral event types one user has a switched-on workflow for. The bot
 * reads it (cached) to queue only the events some workflow listens to.
 */
export async function listActiveWorkflowEventTypes(client: DBClient, userId: string): Promise<string[]> {
  const { data, error } = await client
    .from("workflow_triggers")
    .select("event_type, workflows!inner(enabled)")
    .eq("user_id", userId)
    .eq("workflows.enabled", true)
    .limit(200);
  if (error) throw new Error(`Couldn't load workflow event types: ${error.message}`);
  return [...new Set(data.map((row) => row.event_type))];
}
