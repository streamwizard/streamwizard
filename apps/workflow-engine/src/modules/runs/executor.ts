import { getStep } from "@repo/workflows/catalog/registry";
import { evaluateCondition, type Condition } from "@repo/workflows/conditions/evaluate";
import { findNode, nextNodeId } from "@repo/workflows/definition/graph";
import type { WorkflowDefinition } from "@repo/workflows/definition/schema";
import { stepJobId, type StepJob, type StepOutputs } from "@repo/workflows/queues";
import type { WorkflowRunInfo } from "@repo/supabase/queries/workflows/workflows";
import type { WorkflowRunStatus, WorkflowStepOutcome } from "@repo/supabase/queries/workflows/runs";
import type { BoundHandler, StepResult, StepServices } from "@/modules/steps/types";
import { StepError } from "@/modules/steps/types";

/**
 * Runs one step of one run. Each step is its own queue job: the executor
 * loads the pinned revision, does the step, writes its log line, then either
 * queues the next step (with a delay for a wait or a reschedule) or ends the
 * run. Everything outside is injected, so the flow is tested without Redis,
 * Supabase or Twitch.
 */

type ExecutorDeps = {
  workflow(workflowId: string): Promise<WorkflowRunInfo | null>;
  definition(workflowId: string, version: number): Promise<WorkflowDefinition | null>;
  handler(type: string): BoundHandler | undefined;
  /** The owner's plan step cap, also the cap on steps one run may take. */
  maxSteps(userId: string): Promise<number>;
  logStep(line: {
    runId: string;
    seq: number;
    nodeId: string;
    stepType: string;
    outcome: WorkflowStepOutcome;
    message: string | null;
  }): Promise<void>;
  finishRun(runId: string, status: Exclude<WorkflowRunStatus, "running">, error: string | null): Promise<void>;
  enqueue(job: StepJob, opts: { jobId: string; delayMs: number }): Promise<void>;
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

  async function finish(job: StepJob, status: Exclude<WorkflowRunStatus, "running">, error: string | null): Promise<StepOutcome> {
    await deps.finishRun(job.runId, status, error);
    return { kind: "finished", status, error };
  }

  async function advance(job: StepJob, nextId: string | null, outputs: StepOutputs, delayMs = 0): Promise<StepOutcome> {
    if (nextId === null) return finish(job, "succeeded", null);
    const seq = job.seq + 1;
    await deps.enqueue({ ...job, nodeId: nextId, seq, outputs }, { jobId: stepJobId(job.runId, seq), delayMs });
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

    const definition = await deps.definition(job.workflowId, job.version);
    const node = definition ? findNode(definition, job.nodeId) : undefined;
    const step = node ? getStep(node.type) : undefined;
    if (!definition || !node || !step) return finish(job, "failed", "This workflow changed while it was running.");

    if (job.seq > (await deps.maxSteps(job.userId))) {
      return finish(job, "failed", "This run took more steps than your plan allows.");
    }

    const log = (outcome: WorkflowStepOutcome, message: string | null) =>
      deps.logStep({ runId: job.runId, seq: job.seq, nodeId: node.id, stepType: node.type, outcome, message });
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
      const yes = evaluateCondition((config.data as { when: Condition }).when, scope);
      await log("ok", yes ? "Condition met: Yes" : "Condition not met: No");
      return advance(job, nextNodeId(definition, node.id, yes ? "yes" : "no"), job.outputs);
    }
    if (node.type === "flow.wait") {
      const seconds = (config.data as { seconds: number }).seconds;
      await log("ok", `Waited ${seconds} s`);
      return advance(job, nextNodeId(definition, node.id, "next"), job.outputs, seconds * 1000);
    }

    const handler = deps.handler(node.type);
    if (!handler) {
      await log("failed", `"${step.label}" can't run right now.`);
      return finish(job, "failed", `"${step.label}" can't run right now.`);
    }

    let result: StepResult;
    try {
      result = await handler.run({
        config: config.data,
        scope,
        ctx: {
          userId: job.userId,
          broadcasterId: job.event.broadcasterId,
          runId: job.runId,
          seq: job.seq,
          idempotencyKey: `${job.runId}:${job.seq}`,
          test: job.test,
        },
        services: deps.services,
      });
    } catch (error) {
      const stepError = error instanceof StepError ? error : null;
      const retryable = stepError ? stepError.retryable : true;
      if (retryable && !lastAttempt) throw error;
      const message = stepError?.userMessage ?? `"${step.label}" failed.`;
      await log("failed", message);
      await deps.finishRun(job.runId, "failed", message);
      // A non-retryable StepError is an expected outcome (reconnect Twitch, refused); anything else gets reported.
      const expected = stepError !== null && !stepError.retryable;
      return { kind: "finished", status: "failed", error: message, unexpected: expected ? undefined : error };
    }

    if ("retryAt" in result) {
      await log("rescheduled", result.reason);
      // Same node again, as the next seq (each seq is one log line and one job id).
      const seq = job.seq + 1;
      const delayMs = delayUntil(result.retryAt, now());
      await deps.enqueue({ ...job, seq }, { jobId: stepJobId(job.runId, seq), delayMs });
      return { kind: "next", nodeId: node.id, delayMs };
    }
    if ("skip" in result) {
      await log("skipped", result.skip);
      return advance(job, nextNodeId(definition, node.id, "next"), job.outputs);
    }
    await log("ok", result.message ?? step.label);
    const outputs = result.outputs ? { ...job.outputs, [node.id]: result.outputs } : job.outputs;
    return advance(job, nextNodeId(definition, node.id, "next"), outputs);
  }

  return { run };
}

export type Executor = ReturnType<typeof createExecutor>;
