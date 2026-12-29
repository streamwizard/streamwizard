import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "../../types/supabase";
import { workflowWriteError } from "./workflows";

type DBClient = SupabaseClient<Database>;

/**
 * The dashboard's reads and writes of a streamer's own workflows. They run
 * on the signed-in user's client, so RLS keeps every call to their own rows;
 * the user id filter is there for the query plan and as a second check.
 */

/** One row of the "My workflows" list. */
export type WorkflowListItem = {
  id: string;
  name: string;
  enabled: boolean;
  /** Made for a ready-made command, so it doesn't count towards the plan's number of workflows. */
  isReadyMade: boolean;
  /** It was switched off because the plan allows fewer. */
  offByPlan: boolean;
  updatedAt: string;
  triggerType: string | null;
  triggerConfig: unknown;
  /** Its newest run on stream; tests don't count. Null when it never ran, or longer ago than the history is kept. */
  lastRun: { status: string; startedAt: string } | null;
};

export async function listWorkflows(client: DBClient, userId: string): Promise<WorkflowListItem[]> {
  const { data, error } = await client
    .from("workflows")
    .select("id, name, enabled, ready_made, off_reason, updated_at, workflow_triggers(trigger_type, config), workflow_runs(status, started_at)")
    .eq("user_id", userId)
    .eq("workflow_runs.is_test", false)
    .order("started_at", { referencedTable: "workflow_runs", ascending: false })
    .limit(1, { referencedTable: "workflow_runs" })
    .order("created_at", { ascending: true })
    .limit(200);
  if (error) throw new Error(`Couldn't load workflows: ${error.message}`);
  return data.map((row) => {
    const trigger = Array.isArray(row.workflow_triggers) ? row.workflow_triggers[0] : row.workflow_triggers;
    const run = row.workflow_runs[0];
    return {
      id: row.id,
      name: row.name,
      enabled: row.enabled,
      isReadyMade: row.ready_made !== null,
      offByPlan: row.off_reason === "plan_limit",
      updatedAt: row.updated_at,
      triggerType: trigger?.trigger_type ?? null,
      triggerConfig: trigger?.config ?? null,
      lastRun: run ? { status: run.status, startedAt: run.started_at } : null,
    };
  });
}

/** The ones that count towards the plan: without those of ready-made commands. */
export async function countWorkflows(client: DBClient, userId: string): Promise<number> {
  const { count, error } = await client.from("workflows").select("id", { count: "exact", head: true }).eq("user_id", userId).is("ready_made", null);
  if (error) throw new Error(`Couldn't count workflows: ${error.message}`);
  return count ?? 0;
}

/** The id of the workflow of a ready-made command. Null when it isn't made yet. */
export async function getReadyMadeWorkflow(client: DBClient, userId: string, readyMade: string): Promise<string | null> {
  const { data, error } = await client
    .from("workflows")
    .select("id")
    .eq("user_id", userId)
    .eq("ready_made", readyMade)
    .maybeSingle();
  if (error) throw new Error(`Couldn't load the workflow of a ready-made command: ${error.message}`);
  return data?.id ?? null;
}

/** Every workflow of the user with its live definition, by name. Raw jsonb: parse it with `readDefinition`. */
export async function listWorkflowDefinitions(client: DBClient, userId: string): Promise<{ id: string; name: string; enabled: boolean; definition: unknown }[]> {
  const { data, error } = await client
    .from("workflows")
    .select("id, name, enabled, live:workflow_revisions!workflows_current_revision_fkey(definition)")
    .eq("user_id", userId)
    .order("name", { ascending: true })
    .limit(200);
  if (error) throw new Error(`Couldn't load the steps of the workflows: ${error.message}`);
  return data.map((row) => ({ id: row.id, name: row.name, enabled: row.enabled, definition: row.live?.definition ?? null }));
}

/** A workflow with the definition of its live version, for the editor. */
export type WorkflowForEdit = {
  id: string;
  name: string;
  enabled: boolean;
  version: number | null;
  definition: unknown;
  /** The step types a ready-made one came with. Null for one of their own. */
  readyMadeSteps: string[] | null;
};

export async function getWorkflowForEdit(client: DBClient, userId: string, workflowId: string): Promise<WorkflowForEdit | null> {
  const { data, error } = await client
    .from("workflows")
    .select("id, name, enabled, current_version, ready_made_steps")
    .eq("id", workflowId)
    .eq("user_id", userId)
    .maybeSingle();
  if (error) throw new Error(`Couldn't load workflow: ${error.message}`);
  if (!data) return null;
  const workflow = { id: data.id, name: data.name, enabled: data.enabled, version: data.current_version, readyMadeSteps: data.ready_made_steps };
  if (data.current_version === null) return { ...workflow, definition: null };

  const revision = await client
    .from("workflow_revisions")
    .select("definition")
    .eq("workflow_id", workflowId)
    .eq("version", data.current_version)
    .maybeSingle();
  if (revision.error) throw new Error(`Couldn't load workflow version: ${revision.error.message}`);
  return { ...workflow, definition: revision.data?.definition ?? null };
}

/** Turns a workflow on or off. Returns false when it isn't the user's; throws WorkflowOnLimitError when the plan is full, WorkflowCommandError when its slash command has no room. */
export async function setWorkflowEnabled(client: DBClient, userId: string, workflowId: string, enabled: boolean): Promise<boolean> {
  const { data, error } = await client
    .from("workflows")
    .update({ enabled })
    .eq("id", workflowId)
    .eq("user_id", userId)
    .select("id");
  if (error) throw workflowWriteError(error, "Couldn't update workflow");
  return data.length > 0;
}

/** Switches every workflow of an account off, for when the account is banned. Service role. */
export async function switchOffAllWorkflows(client: DBClient, userId: string): Promise<void> {
  const { error } = await client.from("workflows").update({ enabled: false }).eq("user_id", userId).eq("enabled", true);
  if (error) throw new Error(`Couldn't switch workflows off: ${error.message}`);
}

/** Deletes a workflow with its versions, trigger and history (cascade). Returns false when it isn't the user's. */
export async function deleteWorkflow(client: DBClient, userId: string, workflowId: string): Promise<boolean> {
  const { data, error } = await client.from("workflows").delete().eq("id", workflowId).eq("user_id", userId).select("id");
  if (error) throw new Error(`Couldn't delete workflow: ${error.message}`);
  return data.length > 0;
}

/** The user's workflows whose steps use any of these overlay items, by name: for the warning before one is deleted. */
export async function listWorkflowsUsingOverlayItems(client: DBClient, userId: string, itemIds: string[]): Promise<{ itemId: string; workflowName: string }[]> {
  if (itemIds.length === 0) return [];
  const { data, error } = await client
    .from("workflow_resource_refs")
    .select("ref_id, workflows!inner(name, user_id)")
    .eq("kind", "overlay_item")
    .in("ref_id", itemIds)
    .eq("workflows.user_id", userId)
    .limit(500);
  if (error) throw new Error(`Couldn't load workflows that use these items: ${error.message}`);
  return data.map((row) => ({ itemId: row.ref_id, workflowName: row.workflows.name }));
}

export const WORKFLOW_HISTORY_COLUMNS =
  "id, status, error, is_test, started_at, finished_at, trigger_event, workflow_run_steps(seq, node_id, step_type, outcome, message)";

/** The newest runs of one workflow, each with its step log, for the history list. */
export async function listWorkflowRuns(client: DBClient, userId: string, workflowId: string, limit = 50) {
  const { data, error } = await client
    .from("workflow_runs")
    .select(WORKFLOW_HISTORY_COLUMNS)
    .eq("workflow_id", workflowId)
    .eq("user_id", userId)
    .order("started_at", { ascending: false })
    .order("seq", { referencedTable: "workflow_run_steps", ascending: true })
    .limit(Math.min(Math.max(limit, 1), 100));
  if (error) throw new Error(`Couldn't load workflow history: ${error.message}`);
  return data;
}

/** The workflow and stored event of one of the user's runs, for "Replay this event". */
export async function getRunForReplay(client: DBClient, userId: string, runId: string) {
  const { data, error } = await client
    .from("workflow_runs")
    .select("workflow_id, trigger_event")
    .eq("id", runId)
    .eq("user_id", userId)
    .maybeSingle();
  if (error) throw new Error(`Couldn't load workflow run: ${error.message}`);
  return data ? { workflowId: data.workflow_id, event: data.trigger_event } : null;
}

/** One run as one step saw it: the trigger's runs carry their event, a step's runs its log rows. */
export type StepRunRow = {
  id: string;
  is_test: boolean;
  status: string;
  started_at: string;
  trigger_event?: unknown;
  workflow_run_steps?: { seq: number; outcome: string; message: string | null; detail: unknown; at: string }[];
};

/**
 * The newest runs of a workflow that reached one step, for the step details
 * window: the trigger's runs with their event (every run starts there), a
 * step's runs with only its own log rows.
 */
export async function listStepRuns(
  client: DBClient,
  userId: string,
  workflowId: string,
  step: { nodeId: string; isTrigger: boolean },
  limit = 20,
): Promise<StepRunRow[]> {
  const base = client.from("workflow_runs");
  const query = step.isTrigger
    ? base.select("id, is_test, status, started_at, trigger_event")
    : base
        .select("id, is_test, status, started_at, workflow_run_steps!inner(seq, outcome, message, detail, at)")
        .eq("workflow_run_steps.node_id", step.nodeId)
        .order("seq", { referencedTable: "workflow_run_steps", ascending: true });
  const { data, error } = await query
    .eq("workflow_id", workflowId)
    .eq("user_id", userId)
    .order("started_at", { ascending: false })
    .limit(Math.min(Math.max(limit, 1), 50));
  if (error) throw new Error(`Couldn't load this step's runs: ${error.message}`);
  return data as StepRunRow[];
}
