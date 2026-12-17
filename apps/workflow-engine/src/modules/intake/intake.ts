import { getStep } from "@repo/workflows/catalog/registry";
import { nextNodeId } from "@repo/workflows/definition/graph";
import type { WorkflowDefinition } from "@repo/workflows/definition/schema";
import { type EventJob, eventJobId, MAX_CHAIN_DEPTH, type StepJob, stepJobId } from "@repo/workflows/queues";
import type { ActiveWorkflowTrigger } from "@repo/supabase/queries/workflows/triggers";
import type { Json } from "@repo/supabase";
import { triggerMatches } from "./match";

/**
 * Turns one neutral event into runs: finds the streamer's switched-on
 * workflows that listen to it, applies the loop guard and the per-minute cap,
 * writes each run's summary row and queues its first step. Dependencies are
 * injected so this is tested without Redis or Supabase.
 */

type IntakeDeps = {
  isOwnMessage(messageId: string): Promise<boolean>;
  triggers(userId: string, eventType: string): Promise<ActiveWorkflowTrigger[]>;
  definition(workflowId: string, version: number): Promise<WorkflowDefinition | null>;
  maxRunsPerMinute(userId: string): Promise<number>;
  allowRun(userId: string, maxPerMinute: number): Promise<boolean>;
  /** Writes the run row; false when it already exists (a duplicate event). */
  startRun(run: {
    id: string;
    workflowId: string;
    userId: string;
    version: number;
    triggerEvent: Json;
    isTest: boolean;
    chainDepth: number;
    finished?: { status: "skipped" | "succeeded"; error: string | null };
  }): Promise<boolean>;
  enqueue(job: StepJob, opts: { jobId: string; delayMs: number }): Promise<void>;
  /** Deterministic run id: uuidv5 of the workflow and the event's job id. */
  runId(workflowId: string, eventJobId: string): string;
};

export type IntakeResult = {
  started: string[];
  skipped: { workflowId: string; reason: string }[];
  /** Set when the whole event was dropped before matching. */
  ignored?: "own_message" | "chain_too_deep";
};

export function createIntake(deps: IntakeDeps) {
  async function handle(job: EventJob): Promise<IntakeResult> {
    const result: IntakeResult = { started: [], skipped: [] };
    const { event } = job;

    if (job.chainDepth > MAX_CHAIN_DEPTH) return { ...result, ignored: "chain_too_deep" };
    // Our own chat message must not start a workflow (that's how loops begin).
    if (event.type === "stream.chat_message" && (await deps.isOwnMessage(event.data.messageId))) {
      return { ...result, ignored: "own_message" };
    }

    // TODO(SW-555): "Try it" must also run a workflow that is still switched off.
    const triggers = (await deps.triggers(job.userId, event.type)).filter(
      (t) => (!job.workflowId || t.workflow_id === job.workflowId) && triggerMatches(t, event),
    );
    if (triggers.length === 0) return result;

    const maxPerMinute = await deps.maxRunsPerMinute(job.userId);
    const eventId = eventJobId(event);

    for (const trigger of triggers) {
      const definition = await deps.definition(trigger.workflow_id, trigger.version);
      const triggerNode = definition?.nodes.find((n) => getStep(n.type)?.kind === "trigger");
      if (!definition || !triggerNode) {
        result.skipped.push({ workflowId: trigger.workflow_id, reason: "definition_missing" });
        continue;
      }
      const run = {
        id: deps.runId(trigger.workflow_id, eventId),
        workflowId: trigger.workflow_id,
        userId: job.userId,
        version: trigger.version,
        triggerEvent: event as unknown as Json,
        isTest: job.test,
        chainDepth: job.chainDepth,
      };

      if (!(await deps.allowRun(job.userId, maxPerMinute))) {
        await deps.startRun({
          ...run,
          finished: { status: "skipped", error: `Skipped: more than ${maxPerMinute} runs started in one minute.` },
        });
        result.skipped.push({ workflowId: trigger.workflow_id, reason: "rate_limited" });
        continue;
      }

      const first = nextNodeId(definition, triggerNode.id, "next");
      const created = await deps.startRun(first === null ? { ...run, finished: { status: "succeeded", error: null } } : run);
      if (!created) {
        result.skipped.push({ workflowId: trigger.workflow_id, reason: "duplicate" });
        continue;
      }
      if (first !== null) {
        await deps.enqueue(
          {
            runId: run.id,
            workflowId: run.workflowId,
            userId: run.userId,
            version: run.version,
            nodeId: first,
            seq: 1,
            chainDepth: job.chainDepth,
            test: job.test,
            event,
            outputs: {},
          },
          { jobId: stepJobId(run.id, 1), delayMs: 0 },
        );
      }
      result.started.push(run.id);
    }
    return result;
  }

  return { handle };
}

export type Intake = ReturnType<typeof createIntake>;
