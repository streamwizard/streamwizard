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
 * Saves a workflow version in one go: the immutable revision, the trigger
 * index row the bot reads, and the workflow pointing at the new version.
 * Creates the workflow when `workflowId` is null. RLS applies to the caller's
 * client, so a user can only save their own.
 */
export async function saveWorkflowVersion(
  client: DBClient,
  input: {
    workflowId: string | null;
    userId: string;
    name: string;
    enabled: boolean;
    definition: Json;
    schemaVersion: number;
    trigger: { provider: string; eventType: string; triggerType: string; config: Json };
  },
): Promise<{ workflowId: string; version: number }> {
  let workflowId = input.workflowId;
  let version = 1;
  if (workflowId === null) {
    const { data, error } = await client
      .from("workflows")
      .insert({ user_id: input.userId, name: input.name })
      .select("id")
      .single();
    if (error) throw new Error(`Couldn't create workflow: ${error.message}`);
    workflowId = data.id;
  } else {
    const { data, error } = await client
      .from("workflow_revisions")
      .select("version")
      .eq("workflow_id", workflowId)
      .order("version", { ascending: false })
      .limit(1)
      .maybeSingle();
    if (error) throw new Error(`Couldn't read workflow versions: ${error.message}`);
    version = (data?.version ?? 0) + 1;
  }

  const revision = await client.from("workflow_revisions").insert({
    workflow_id: workflowId,
    version,
    schema_version: input.schemaVersion,
    definition: input.definition,
  });
  if (revision.error) throw new Error(`Couldn't save workflow version: ${revision.error.message}`);

  const trigger = await client.from("workflow_triggers").upsert(
    {
      workflow_id: workflowId,
      user_id: input.userId,
      provider: input.trigger.provider,
      event_type: input.trigger.eventType,
      trigger_type: input.trigger.triggerType,
      config: input.trigger.config,
    },
    { onConflict: "workflow_id" },
  );
  if (trigger.error) throw new Error(`Couldn't save workflow trigger: ${trigger.error.message}`);

  const update = await client
    .from("workflows")
    .update({ name: input.name, enabled: input.enabled, current_version: version })
    .eq("id", workflowId);
  if (update.error) throw new Error(`Couldn't update workflow: ${update.error.message}`);

  return { workflowId, version };
}
