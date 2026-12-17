import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database, Json } from "../../types/supabase";

type DBClient = SupabaseClient<Database>;

export type Workflow = Database["public"]["Tables"]["workflows"]["Row"];

/** What the engine needs before running a step: is it still on, and which version is live. */
export const WORKFLOW_RUN_COLUMNS = "id, user_id, enabled, current_version";
export type WorkflowRunInfo = Pick<Workflow, "id" | "user_id" | "enabled" | "current_version">;

export async function getWorkflowRunInfo(client: DBClient, workflowId: string): Promise<WorkflowRunInfo | null> {
  const { data, error } = await client.from("workflows").select(WORKFLOW_RUN_COLUMNS).eq("id", workflowId).maybeSingle();
  if (error) throw new Error(`Couldn't load workflow: ${error.message}`);
  return data;
}

/**
 * Saves a workflow version in one transaction (save_workflow_version): the
 * immutable revision, the trigger index row the bot reads, and the workflow
 * pointing at the new version. Creates the workflow when `workflowId` is null.
 * Runs as the caller, so RLS keeps it to their own workflows.
 */
export async function saveWorkflowVersion(
  client: DBClient,
  input: {
    workflowId: string | null;
    /** Only for a service-role client (the engine's local test script); a signed-in caller saves as themselves. */
    userId?: string;
    name: string;
    enabled: boolean;
    definition: Json;
    schemaVersion: number;
    trigger: { provider: string; eventType: string; triggerType: string; config: Json };
    /** Other event types its steps wait for ("Wait for something"), so the producers forward them. */
    listensTo: string[];
  },
): Promise<{ workflowId: string; version: number }> {
  const { data, error } = await client
    .rpc("save_workflow_version", {
      // The generated Args type says string; the function takes null for a new workflow.
      p_workflow_id: input.workflowId as string,
      p_name: input.name,
      p_enabled: input.enabled,
      p_definition: input.definition,
      p_schema_version: input.schemaVersion,
      p_provider: input.trigger.provider,
      p_event_type: input.trigger.eventType,
      p_trigger_type: input.trigger.triggerType,
      p_trigger_config: input.trigger.config,
      p_listens_to: input.listensTo,
      ...(input.userId ? { p_user_id: input.userId } : {}),
    })
    .single();
  if (error) throw new Error(`Couldn't save workflow: ${error.message}`);
  return { workflowId: data.workflow_id, version: data.version };
}
