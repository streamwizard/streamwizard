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
  error: string | null;
  isTest: boolean;
  startedAt: string;
  /** What started it, in plain words. */
  what: string;
  steps: RunHistoryStep[];
};

/** Turns stored runs into the plain-words lines the history list shows. */
export function toRunHistory(rows: RunRow[]): RunHistoryItem[] {
  return rows.map((row) => {
    const event = NeutralEventSchema.safeParse(row.trigger_event);
    const lastSeq = Math.max(...row.workflow_run_steps.map((step) => step.seq));
    return {
      id: row.id,
      status: row.status,
      error: row.error,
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
