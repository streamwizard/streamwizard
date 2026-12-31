import { z } from "zod";
import type { NeutralEvent } from "./events/types";
import { OutcomeNoteSchema } from "./outcome-notes";
import { StepOutputValueSchema } from "./step-outputs";

/**
 * What a step's log row keeps beside its message (`workflow_run_steps.detail`):
 * the values it gave later steps that time, and its explanation code. Read
 * back through the schema, never trusted as stored. Also what a run's row
 * keeps of the event that started it (`workflow_runs.trigger_event`).
 */

export const StepRunDetailSchema = z.object({
  outputs: z.record(z.string().max(60), StepOutputValueSchema).optional(),
  note: OutcomeNoteSchema.optional(),
});
export type StepRunDetail = z.infer<typeof StepRunDetailSchema>;

/**
 * Both columns have a limit in bytes, 8 KB for the detail and 16 KB for the
 * event, and the database takes up to 1.3 times what the JSON text does.
 */
const MAX_OUTPUTS_BYTES = 6000;
const MAX_EVENT_BYTES = 12_000;

/** Letters aren't bytes: a Japanese one takes three, an emoji four. */
const jsonBytes = (value: unknown) => new TextEncoder().encode(JSON.stringify(value)).length;

/** The detail to store, or null when there's nothing worth keeping. Outputs too big for the column are left out. */
export function stepRunDetail(outputs: StepRunDetail["outputs"], note: StepRunDetail["note"]): StepRunDetail | null {
  const kept = outputs && Object.keys(outputs).length > 0 && jsonBytes(outputs) <= MAX_OUTPUTS_BYTES ? outputs : undefined;
  if (!kept && !note) return null;
  return { ...(kept ? { outputs: kept } : {}), ...(note ? { note } : {}) };
}

/**
 * The event as the run's row keeps it. A member with very many roles makes it
 * too big: then it goes without them. A fact that is missing is one the bot
 * didn't know, while a part of the list would be a wrong answer.
 */
export function storedEvent(event: NeutralEvent): NeutralEvent {
  if (jsonBytes(event) <= MAX_EVENT_BYTES || !("member" in event.data) || !event.data.member?.roles) return event;
  const { roles: _tooMany, ...member } = event.data.member;
  return { ...event, data: { ...event.data, member } } as NeutralEvent;
}

/** A stored detail read back, or an empty one when it doesn't fit the schema (older rows, a change of shape). */
export function readStepRunDetail(raw: unknown): StepRunDetail {
  const parsed = StepRunDetailSchema.safeParse(raw ?? {});
  return parsed.success ? parsed.data : {};
}
