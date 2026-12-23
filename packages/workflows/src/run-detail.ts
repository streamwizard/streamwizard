import { z } from "zod";
import { OutcomeNoteSchema } from "./outcome-notes";

/**
 * What a step's log row keeps beside its message (`workflow_run_steps.detail`):
 * the values it gave later steps that time, and its explanation code. Read
 * back through the schema, never trusted as stored.
 */

const OutputValue = z.union([z.string().max(1000), z.number(), z.boolean(), z.null()]);

export const StepRunDetailSchema = z.object({
  outputs: z.record(z.string().max(60), OutputValue).optional(),
  note: OutcomeNoteSchema.optional(),
});
export type StepRunDetail = z.infer<typeof StepRunDetailSchema>;

/** The column holds at most 8 KB; leave room for the note. */
const MAX_DETAIL_CHARS = 7000;

/** The detail to store, or null when there's nothing worth keeping. Outputs too big for the column are left out. */
export function stepRunDetail(outputs: StepRunDetail["outputs"], note: StepRunDetail["note"]): StepRunDetail | null {
  const kept = outputs && Object.keys(outputs).length > 0 && JSON.stringify(outputs).length <= MAX_DETAIL_CHARS ? outputs : undefined;
  if (!kept && !note) return null;
  return { ...(kept ? { outputs: kept } : {}), ...(note ? { note } : {}) };
}

/** A stored detail read back, or an empty one when it doesn't fit the schema (older rows, a change of shape). */
export function readStepRunDetail(raw: unknown): StepRunDetail {
  const parsed = StepRunDetailSchema.safeParse(raw ?? {});
  return parsed.success ? parsed.data : {};
}
