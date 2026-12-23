import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database, Json } from "../../types/supabase";

type DBClient = SupabaseClient<Database>;

export type WorkflowRun = Database["public"]["Tables"]["workflow_runs"]["Row"];
export type WorkflowRunStatus = "running" | "succeeded" | "failed" | "skipped" | "cancelled";
export type WorkflowStepOutcome = "ok" | "skipped" | "failed" | "rescheduled";

/**
 * Writes the run's summary row. Run ids are deterministic, so a duplicate
 * event finds the row already there: returns false and the caller doesn't
 * start a second run. Service role only.
 */
export async function startWorkflowRun(
  client: DBClient,
  run: {
    id: string;
    workflowId: string;
    userId: string;
    version: number;
    triggerEvent: Json;
    isTest: boolean;
    chainDepth: number;
    /** Set for a run that ends before its first step (skipped by a limit). */
    finished?: { status: Exclude<WorkflowRunStatus, "running">; error: string | null };
  },
): Promise<boolean> {
  const now = new Date().toISOString();
  const { data, error } = await client
    .from("workflow_runs")
    .upsert(
      {
        id: run.id,
        workflow_id: run.workflowId,
        user_id: run.userId,
        version: run.version,
        trigger_event: run.triggerEvent,
        is_test: run.isTest,
        chain_depth: run.chainDepth,
        status: run.finished?.status ?? "running",
        error: run.finished?.error ?? null,
        finished_at: run.finished ? now : null,
      },
      { onConflict: "id", ignoreDuplicates: true },
    )
    .select("id");
  if (error) throw new Error(`Couldn't start workflow run: ${error.message}`);
  return data.length > 0;
}

/** Whether a run is still running and has no step in its log yet (its first step isn't queued, or not done). */
export async function hasNoWorkflowRunSteps(client: DBClient, runId: string): Promise<boolean> {
  const { data, error } = await client
    .from("workflow_runs")
    .select("workflow_run_steps(seq)")
    .eq("id", runId)
    .eq("status", "running")
    .limit(1, { referencedTable: "workflow_run_steps" })
    .maybeSingle();
  if (error) throw new Error(`Couldn't load workflow run: ${error.message}`);
  return data !== null && data.workflow_run_steps.length === 0;
}

/** Ends a run once; a second call (a retried job) leaves the first result. */
export async function finishWorkflowRun(
  client: DBClient,
  runId: string,
  status: Exclude<WorkflowRunStatus, "running">,
  error: string | null = null,
): Promise<void> {
  const result = await client
    .from("workflow_runs")
    .update({ status, error, finished_at: new Date().toISOString() })
    .eq("id", runId)
    .eq("status", "running");
  if (result.error) throw new Error(`Couldn't finish workflow run: ${result.error.message}`);
}

/**
 * One step-log line. (run_id, seq) is unique, so a retried step job rewrites
 * its own line.
 */
export async function logWorkflowRunStep(
  client: DBClient,
  step: {
    runId: string;
    seq: number;
    nodeId: string;
    stepType: string;
    outcome: WorkflowStepOutcome;
    message: string | null;
    detail?: Json;
  },
): Promise<void> {
  const { error } = await client.from("workflow_run_steps").upsert(
    {
      run_id: step.runId,
      seq: step.seq,
      node_id: step.nodeId,
      step_type: step.stepType,
      outcome: step.outcome,
      message: step.message,
      detail: step.detail ?? null,
      at: new Date().toISOString(),
    },
    { onConflict: "run_id,seq" },
  );
  if (error) throw new Error(`Couldn't log workflow step: ${error.message}`);
}

/** Deletes up to `limit` runs past their owner's plan retention. Returns how many went. */
export async function purgeExpiredWorkflowRuns(client: DBClient, limit: number): Promise<number> {
  const { data, error } = await client.rpc("purge_expired_workflow_runs", { p_limit: limit });
  if (error) throw new Error(`Couldn't purge workflow runs: ${error.message}`);
  return data;
}

/** Marks runs that lost their queue job as failed. Returns how many. */
export async function failOrphanedWorkflowRuns(client: DBClient): Promise<number> {
  const { data, error } = await client.rpc("fail_orphaned_workflow_runs");
  if (error) throw new Error(`Couldn't fail orphaned workflow runs: ${error.message}`);
  return data;
}

/** One run's summary with its step log, oldest step first. */
export async function getWorkflowRunWithSteps(client: DBClient, runId: string) {
  const { data, error } = await client
    .from("workflow_runs")
    .select("id, status, error, started_at, finished_at, workflow_run_steps(seq, node_id, step_type, outcome, message)")
    .eq("id", runId)
    .order("seq", { referencedTable: "workflow_run_steps", ascending: true })
    .maybeSingle();
  if (error) throw new Error(`Couldn't load workflow run: ${error.message}`);
  return data;
}

/** The newest run of a workflow started at or after `since` (ISO time), or null. */
export async function getLatestWorkflowRunSince(client: DBClient, workflowId: string, since: string) {
  const { data, error } = await client
    .from("workflow_runs")
    .select("id, status")
    .eq("workflow_id", workflowId)
    .gte("started_at", since)
    .order("started_at", { ascending: false })
    .limit(1)
    .maybeSingle();
  if (error) throw new Error(`Couldn't load workflow runs: ${error.message}`);
  return data;
}
