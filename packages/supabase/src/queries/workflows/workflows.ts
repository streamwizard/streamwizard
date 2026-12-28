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

/** The workflow was saved somewhere else since the version the edits were made on. */
export class WorkflowChangedError extends Error {
  constructor() {
    super("The workflow changed since it was loaded");
    this.name = "WorkflowChangedError";
  }
}

/** The plan doesn't allow one more workflow to be on. */
export class WorkflowOnLimitError extends Error {
  constructor() {
    super("The plan's limit of workflows that are on is reached");
    this.name = "WorkflowOnLimitError";
  }
}

/** The plan doesn't allow one more workflow, on or off. */
export class WorkflowCountLimitError extends Error {
  constructor() {
    super("The plan's limit of workflows is reached");
    this.name = "WorkflowCountLimitError";
  }
}

/** Another workflow that is on has the same slash command, or the plan's number of commands is reached. */
export class WorkflowCommandError extends Error {
  constructor() {
    super("There is no room for this workflow's slash command");
    this.name = "WorkflowCommandError";
  }
}

/** The database's own refusals (SQLSTATEs raised by the workflow functions) as errors a caller can tell apart. */
export function workflowWriteError(error: { code?: string; message: string }, what: string): Error {
  if (error.code === "WF409") return new WorkflowChangedError();
  if (error.code === "WF402") return new WorkflowOnLimitError();
  if (error.code === "WF412") return new WorkflowCommandError();
  // enforce_workflow_count_cap has no code of its own.
  if (error.message === "workflow limit reached") return new WorkflowCountLimitError();
  return new Error(`${what}: ${error.message}`);
}

/**
 * Saves a workflow version in one transaction (save_workflow_version): the
 * immutable revision, the trigger index row the bot reads, the overlay items
 * it uses, and the workflow pointing at the new version. Creates the workflow
 * when `workflowId` is null. Keeps the last 10 versions. The function checks
 * the owner itself. `becameOwn`: a ready-made one got more than it came with,
 * so from now on it counts towards the plan. Throws WorkflowChangedError,
 * WorkflowCountLimitError, WorkflowOnLimitError or WorkflowCommandError.
 */
export async function saveWorkflowVersion(
  client: DBClient,
  input: {
    workflowId: string | null;
    /** Only for a service-role client; a signed-in caller saves as themselves. */
    userId?: string;
    name: string;
    /** Null leaves On/Off as it is (a new workflow starts off). */
    enabled: boolean | null;
    /** The version the edits were made on; null saves over whatever is there. */
    expectedVersion: number | null;
    definition: Json;
    schemaVersion: number;
    trigger: { provider: string; eventType: string; triggerType: string; config: Json };
    /** Other event types its steps wait for ("Wait for something"), so the producers forward them. */
    listensTo: string[];
    /** The overlay items its steps use, so the overlay editor can warn before one is deleted. */
    overlayItemIds: string[];
    /** The ready-made command a new workflow is for. It doesn't count towards the plan's number of workflows. Only for a service-role client. */
    readyMade?: string;
  },
): Promise<{ workflowId: string; version: number; enabled: boolean; becameOwn: boolean }> {
  const { data, error } = await client
    .rpc("save_workflow_version", {
      // The generated Args type says string; the function takes null for a new workflow.
      p_workflow_id: input.workflowId as string,
      p_name: input.name,
      // Same here: null leaves it as it is.
      p_enabled: input.enabled as boolean,
      p_definition: input.definition,
      p_schema_version: input.schemaVersion,
      p_provider: input.trigger.provider,
      p_event_type: input.trigger.eventType,
      p_trigger_type: input.trigger.triggerType,
      p_trigger_config: input.trigger.config,
      p_listens_to: input.listensTo,
      p_overlay_items: input.overlayItemIds,
      ...(input.expectedVersion === null ? {} : { p_expected_version: input.expectedVersion }),
      ...(input.userId ? { p_user_id: input.userId } : {}),
      ...(input.readyMade ? { p_ready_made: input.readyMade } : {}),
    })
    .single();
  if (error) throw workflowWriteError(error, "Couldn't save workflow");
  return { workflowId: data.workflow_id, version: data.version, enabled: data.enabled, becameOwn: data.became_own };
}

/** Deletes versions past the last 10 that no busy run needs, of every workflow. Service role; returns how many. */
export async function pruneWorkflowRevisions(client: DBClient): Promise<number> {
  const { data, error } = await client.rpc("prune_workflow_revisions");
  if (error) throw new Error(`Couldn't clean up workflow versions: ${error.message}`);
  return data;
}

/** Switches off what is over its owner's plan limit; the ones changed last stay on. Service role; returns how many. */
export async function switchOffWorkflowsOverLimit(client: DBClient): Promise<number> {
  const { data, error } = await client.rpc("switch_off_workflows_over_limit");
  if (error) throw new Error(`Couldn't apply workflow limits: ${error.message}`);
  return data;
}
