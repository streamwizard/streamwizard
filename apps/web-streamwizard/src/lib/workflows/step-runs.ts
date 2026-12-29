import type { StepRunRow } from "@repo/supabase/queries/workflows/manage";
import type { TriggerDef } from "@repo/workflows/catalog/types";
import type { WorkflowVariable } from "@repo/workflows/definition/variables";
import { eventValues } from "@repo/workflows/events/member-values";
import { NeutralEventSchema } from "@repo/workflows/events/types";
import { readPath } from "@repo/workflows/lib/path";
import type { OutcomeNote } from "@repo/workflows/outcome-notes";
import { readStepRunDetail } from "@repo/workflows/run-detail";

/** One value a step gave in a run, by its label. */
export type StepRunValue = { label: string; value: string };

export type StepRunLine = { outcome: string; message: string | null; at: string; note?: OutcomeNote; values: StepRunValue[] };

/** One run as one step saw it, for the step details window. */
export type StepRunEntry = { runId: string; isTest: boolean; startedAt: string; status: string; lines: StepRunLine[] };

function shown(value: unknown): string {
  if (Array.isArray(value)) return shown(value.map((item: { name: string }) => item.name).join(", "));
  if (value === null || value === undefined || value === "") return "(empty)";
  if (typeof value === "boolean") return value ? "Yes" : "No";
  return String(value);
}

/**
 * Stored runs as the step details window lists them. A step's values come
 * from its log rows (`detail.outputs`); the trigger's from the run's event.
 * Only the values the pickers offer are listed, by their label.
 */
export function toStepRuns(rows: StepRunRow[], step: { nodeId: string; trigger?: TriggerDef }, variables: readonly WorkflowVariable[]): StepRunEntry[] {
  const labels = new Map(variables.filter((v) => v.nodeId === step.nodeId && !v.hidden).map((v) => [v.path, v.label]));
  const prefix = step.trigger ? "event" : `steps.${step.nodeId}`;
  const values = (outputs: Record<string, unknown>, keys: readonly string[]) =>
    keys.flatMap((key) => {
      const label = labels.get(`${prefix}.${key}`);
      return label && Object.hasOwn(outputs, key) ? [{ label, value: shown(outputs[key]) }] : [];
    });

  return rows.map((row) => {
    const base = { runId: row.id, isTest: row.is_test, startedAt: row.started_at, status: row.status };
    if (step.trigger) {
      const event = NeutralEventSchema.safeParse(row.trigger_event);
      const data = event.success ? eventValues(event.data, new Date(row.started_at)) : {};
      const flat = Object.fromEntries(step.trigger.outputs.map((o) => [o.key, readPath(data, o.key)]));
      return { ...base, lines: [{ outcome: "ok", message: "Started the run", at: row.started_at, values: values(flat, Object.keys(flat)) }] };
    }
    const lines = (row.workflow_run_steps ?? []).map((line) => {
      const detail = readStepRunDetail(line.detail);
      const outputs = detail.outputs ?? {};
      return {
        outcome: line.outcome,
        message: line.message,
        at: line.at,
        ...(detail.note ? { note: detail.note } : {}),
        values: values(outputs, Object.keys(outputs)),
      };
    });
    return { ...base, lines };
  });
}
