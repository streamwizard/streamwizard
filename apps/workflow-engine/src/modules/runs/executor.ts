import { getStep } from "@repo/workflows/catalog/registry";
import { missingScopesForStep } from "@repo/workflows/catalog/scopes";
import { evaluateCondition, type Condition } from "@repo/workflows/conditions/evaluate";
import { choosePath, type WorkflowPath } from "@repo/workflows/conditions/paths";
import { pickRandomPath, type RandomPath, seededFraction } from "@repo/workflows/conditions/random-split";
import { globalScope } from "@repo/workflows/variables/resolve";
import { END_STEP, findNode, nextNodeId } from "@repo/workflows/definition/graph";
import type { CheckedDefinition } from "@/modules/definitions/checked";
import type { WorkflowRunMessage } from "@repo/workflows/messages";
import { MAX_RUN_JOBS, stepJobId, type StepJob, type StepOutputs } from "@repo/workflows/queues";
import type { WorkflowRunInfo } from "@repo/supabase/queries/workflows/workflows";
import type { WorkflowRunStatus, WorkflowStepOutcome } from "@repo/supabase/queries/workflows/runs";
import type { BoundHandler, StepOutputValues, StepResult, StepServices } from "@/modules/steps/types";
import { StepError } from "@/modules/steps/types";
import type { StepResults } from "./step-results";
import type { OutcomeNote } from "@repo/workflows/outcome-notes";
import { type StepRunDetail, stepRunDetail } from "@repo/workflows/run-detail";

/**
 * Runs one step of one run. Each step is its own queue job: the executor
 * loads the pinned revision, does the step, writes its log line, then either
 * queues the next step (with a delay for a wait or a reschedule) or ends the
 * run. Everything outside is injected, so the flow is tested without Redis,
 * Supabase or Twitch.
 */

type ExecutorDeps = {
  workflow(workflowId: string): Promise<WorkflowRunInfo | null>;
  /** The revision, validated against the owner's plan (definitions/checked), or null when it's gone. */
  definition(workflowId: string, version: number, userId: string): Promise<CheckedDefinition | null>;
  handler(type: string): BoundHandler | undefined;
  /** The owner's plan step cap, also the cap on steps one run may take. */
  maxSteps(userId: string): Promise<number>;
  /** What a step's handler did, kept so a retried job doesn't run it twice (runs/step-results). */
  stepResults: StepResults;
  logStep(line: {
    runId: string;
    seq: number;
    nodeId: string;
    stepType: string;
    outcome: WorkflowStepOutcome;
    message: string | null;
    /** The values it gave later steps and its explanation code (`@repo/workflows/run-detail`). */
    detail: StepRunDetail | null;
  }): Promise<void>;
  finishRun(runId: string, status: Exclude<WorkflowRunStatus, "running">, error: string | null): Promise<void>;
  enqueue(job: StepJob, opts: { jobId: string; delayMs: number }): Promise<void>;
  /** The scopes on the owner's Twitch token (null: recorded before scopes were tracked). */
  grantedScopes(userId: string): Promise<readonly string[] | null>;
  /** Live progress for the builder ("Try it") and history. Best effort: must not throw. */
  notify(userId: string, message: WorkflowRunMessage): void;
  services: StepServices;
  now?: () => number;
};

export type StepOutcome =
  | { kind: "next"; nodeId: string; delayMs: number }
  | {
      kind: "finished";
      status: Exclude<WorkflowRunStatus, "running">;
      error: string | null;
      /** An error nobody expected (not a StepError the streamer can act on): the worker reports it. */
      unexpected?: unknown;
    };

function delayUntil(at: Date, now: number): number {
  return Math.max(0, at.getTime() - now);
}

export function createExecutor(deps: ExecutorDeps) {
  const now = deps.now ?? Date.now;

  async function closeRun(job: StepJob, status: Exclude<WorkflowRunStatus, "running">, error: string | null): Promise<void> {
    await deps.finishRun(job.runId, status, error);
    deps.notify(job.userId, { kind: "finished", runId: job.runId, workflowId: job.workflowId, test: job.test, status, error });
  }

  async function finish(job: StepJob, status: Exclude<WorkflowRunStatus, "running">, error: string | null): Promise<StepOutcome> {
    await closeRun(job, status, error);
    return { kind: "finished", status, error };
  }

  async function advance(job: StepJob, nextId: string | null, outputs: StepOutputs, delayMs = 0): Promise<StepOutcome> {
    if (nextId === null) return finish(job, "succeeded", null);
    const seq = job.seq + 1;
    await deps.enqueue({ ...job, nodeId: nextId, seq, stepsTaken: job.stepsTaken + 1, outputs }, { jobId: stepJobId(job.runId, seq), delayMs });
    return { kind: "next", nodeId: nextId, delayMs };
  }

  /**
   * Runs the step in `job`. `lastAttempt` says whether BullMQ will retry if
   * this throws: on the last attempt a failure ends the run instead.
   */
  async function run(job: StepJob, lastAttempt: boolean): Promise<StepOutcome> {
    const workflow = await deps.workflow(job.workflowId);
    if (!workflow) return finish(job, "cancelled", "This workflow was deleted.");
    if (!workflow.enabled && !job.test) return finish(job, "cancelled", "This workflow was switched off.");

    const checked = await deps.definition(job.workflowId, job.version, job.userId);
    if (checked && !checked.ok) return finish(job, "failed", checked.problem);
    const definition = checked?.definition;
    const node = definition ? findNode(definition, job.nodeId) : undefined;
    const step = node ? getStep(node.type) : undefined;
    if (!definition || !node || !step) return finish(job, "failed", "This workflow changed while it was running.");

    if (job.seq >= MAX_RUN_JOBS) {
      return finish(job, "failed", "This run waited on Twitch too many times and was stopped.");
    }
    // End doesn't count toward the plan's step budget, and neither does running a step again.
    if (node.type !== END_STEP && job.stepsTaken >= (await deps.maxSteps(job.userId))) {
      return finish(job, "failed", "This run took more steps than your plan allows.");
    }

    const log = async (outcome: WorkflowStepOutcome, message: string | null, note?: OutcomeNote, outputs?: StepOutputValues) => {
      const detail = stepRunDetail(outputs, note);
      await deps.logStep({ runId: job.runId, seq: job.seq, nodeId: node.id, stepType: node.type, outcome, message, detail });
      deps.notify(job.userId, {
        kind: "step",
        runId: job.runId,
        workflowId: job.workflowId,
        test: job.test,
        seq: job.seq,
        nodeId: node.id,
        outcome,
        message,
        ...(note ? { note } : {}),
      });
    };
    const scope = { event: job.event.data, steps: job.outputs };

    const config = step.config.safeParse(node.config);
    if (!config.success) {
      await log("failed", `"${step.label}" has a setting that isn't valid anymore.`);
      return finish(job, "failed", `"${step.label}" has a setting that isn't valid anymore.`);
    }

    if (node.type === "flow.end") {
      await log("ok", "Ended");
      return finish(job, "succeeded", null);
    }
    if (node.type === "flow.condition") {
      const yes = evaluateCondition((config.data as { when: Condition }).when, { ...scope, ...globalScope() });
      await log("ok", yes ? "Condition met: Yes" : "Condition not met: No");
      return advance(job, nextNodeId(definition, node.id, yes ? "yes" : "no"), job.outputs);
    }
    if (node.type === "flow.choose_path") {
      // The scope is the job's own event and earlier outputs, so a retry of this job picks the same path.
      const path = choosePath((config.data as { paths: WorkflowPath[] }).paths, { ...scope, ...globalScope() });
      await log("ok", `Took path: ${path.label}`);
      return advance(job, nextNodeId(definition, node.id, path.kind), job.outputs);
    }
    if (node.type === "flow.random_split") {
      // Seeded by run and step, so a retry of this job takes the same path.
      const path = pickRandomPath((config.data as { paths: RandomPath[] }).paths, seededFraction(`${job.runId}:${job.seq}`));
      await log("ok", `Took path: ${path.label} (at random)`);
      return advance(job, nextNodeId(definition, node.id, path.kind), job.outputs);
    }
    if (node.type === "flow.wait") {
      const seconds = (config.data as { seconds: number }).seconds;
      // Logged as the wait starts, so no tense: the dashboard shows it as waiting until the next step logs or the run ends.
      await log("ok", `${seconds} s`);
      return advance(job, nextNodeId(definition, node.id, "next"), job.outputs, seconds * 1000);
    }

    const handler = deps.handler(node.type);
    if (!handler) {
      await log("failed", `"${step.label}" can't run right now.`);
      return finish(job, "failed", `"${step.label}" can't run right now.`);
    }

    // Scopes are checked on save too, but a token can lose one after that.
    if (missingScopesForStep(node.type, await deps.grantedScopes(job.userId)).length > 0) {
      await log("skipped", "Reconnect Twitch to use this step.", "reconnect_twitch");
      return advance(job, nextNodeId(definition, node.id, "next"), job.outputs);
    }

    // A retry after the handler already ran (the bookkeeping below failed) reuses its result.
    let result: StepResult | null = await deps.stepResults.get(job.runId, job.seq);
    try {
      result ??= await handler.run({
        config: config.data,
        scope,
        ctx: {
          userId: job.userId,
          broadcasterId: job.event.broadcasterId,
          runId: job.runId,
          seq: job.seq,
          idempotencyKey: `${job.runId}:${job.seq}`,
          test: job.test,
          chainDepth: job.chainDepth,
          chatterId: job.event.type === "stream.chat_message" ? job.event.data.user.id : null,
        },
        services: deps.services,
      });
    } catch (error) {
      const stepError = error instanceof StepError ? error : null;
      const retryable = stepError ? stepError.retryable : true;
      if (retryable && !lastAttempt) throw error;
      const message = stepError?.userMessage ?? `"${step.label}" failed.`;
      await log("failed", message, stepError?.note);
      await closeRun(job, "failed", message);
      // A non-retryable StepError is an expected outcome (reconnect Twitch, refused); anything else gets reported.
      const expected = stepError !== null && !stepError.retryable;
      return { kind: "finished", status: "failed", error: message, unexpected: expected ? undefined : error };
    }

    if (!("retryAt" in result)) await deps.stepResults.save(job.runId, job.seq, result);
    if ("retryAt" in result) {
      await log("rescheduled", result.reason);
      // Same node again, as the next seq (each seq is one log line and one job id).
      const seq = job.seq + 1;
      const delayMs = delayUntil(result.retryAt, now());
      await deps.enqueue({ ...job, seq }, { jobId: stepJobId(job.runId, seq), delayMs });
      return { kind: "next", nodeId: node.id, delayMs };
    }
    if ("skip" in result) {
      await log("skipped", result.skip, result.note);
      return advance(job, nextNodeId(definition, node.id, "next"), job.outputs);
    }
    await log("ok", result.message ?? step.label, undefined, result.outputs);
    const outputs = result.outputs ? { ...job.outputs, [node.id]: result.outputs } : job.outputs;
    return advance(job, nextNodeId(definition, node.id, "next"), outputs);
  }

  return { run };
}

export type Executor = ReturnType<typeof createExecutor>;
