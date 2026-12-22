import type { listWorkflowRuns } from "@repo/supabase/queries/workflows/manage";
import { getStep } from "@repo/workflows/catalog/registry";
import { describeEvent } from "@repo/workflows/events/describe";
import { NeutralEventSchema } from "@repo/workflows/events/types";
import { isWaitingStep } from "@repo/workflows/catalog/flow";

type RunRow = Awaited<ReturnType<typeof listWorkflowRuns>>[number];

export type RunHistoryStep = { seq: number; label: string; outcome: string; message: string | null };

export type RunHistoryItem = {
  id: string;
  status: string;
  /** Why it failed, or which step didn't work, in one line; null when all went well. */
  problem: string | null;
  isTest: boolean;
  startedAt: string;
  /** What started it, in plain words. */
  what: string;
  steps: RunHistoryStep[];
};

/** The engine's reason for a failed run, else the first step that failed in a run that went on. */
function runProblem(row: RunRow): string | null {
  if (row.error) return row.error;
  const failed = row.workflow_run_steps.find((step) => step.outcome === "failed");
  if (failed) return `${getStep(failed.step_type)?.label ?? "A removed step"}: ${failed.message ?? "this step didn't work."}`;
  return row.status === "failed" ? "It stopped before it was done." : null;
}

/** Turns stored runs into the plain-words lines the history list shows. */
export function toRunHistory(rows: RunRow[]): RunHistoryItem[] {
  return rows.map((row) => {
    const event = NeutralEventSchema.safeParse(row.trigger_event);
    const lastSeq = Math.max(...row.workflow_run_steps.map((step) => step.seq));
    return {
      id: row.id,
      status: row.status,
      problem: runProblem(row),
      isTest: row.is_test,
      startedAt: row.started_at,
      what: event.success ? describeEvent(event.data) : "An event",
      steps: row.workflow_run_steps.map((step) => ({
        seq: step.seq,
        label: getStep(step.step_type)?.label ?? "A removed step",
        // A Wait is logged as it starts: while the run is still on it, it is waiting, not done.
        outcome: row.status === "running" && step.seq === lastSeq && isWaitingStep(step.step_type) ? "waiting" : step.outcome,
        message: step.message,
      })),
    };
  });
}
