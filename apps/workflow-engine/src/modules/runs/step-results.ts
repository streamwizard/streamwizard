import { reportError } from "@repo/sentry";
import { EdgeKindSchema } from "@repo/workflows/definition/schema";
import { type OutcomeNote, OutcomeNoteSchema } from "@repo/workflows/outcome-notes";
import { StepOutputValueSchema } from "@repo/workflows/step-outputs";
import { z } from "zod";
import type { CounterStore } from "@/modules/limits/rate";
import type { StepResult } from "@/modules/steps/types";

/**
 * What a step's handler did, kept in Redis right after it ran, before the
 * step is logged and the next one queued. If that bookkeeping fails, BullMQ
 * retries the job; the retry finds the result here and doesn't run the
 * handler again, so a chat message isn't posted twice or a poll started twice.
 */

/** Longer than any retry backoff; the step's job is long done by then. */
const RESULT_TTL_SECONDS = 24 * 60 * 60;

const StoredResultSchema = z.union([
  z.object({ ok: z.literal(true), message: z.string().optional(), outputs: z.record(z.string(), StepOutputValueSchema).optional(), way: EdgeKindSchema.optional() }),
  z.object({ skip: z.string(), note: OutcomeNoteSchema.optional() }),
  z.object({ failed: z.string(), note: OutcomeNoteSchema.optional() }),
]);

/** Only finished results are kept: a "try again later" or a failure that may pass must run the handler again. */
type FinishedResult = Exclude<StepResult, { retryAt: Date }> | { failed: string; note?: OutcomeNote };

export type StepResults = {
  get(runId: string, seq: number): Promise<FinishedResult | null>;
  /** Never throws: the step has run by now, and failing it here would run it again. */
  save(runId: string, seq: number, result: FinishedResult): Promise<void>;
};

export function createStepResults(store: Pick<CounterStore, "get" | "set">): StepResults {
  const key = (runId: string, seq: number) => `wf:done:${runId}:${seq}`;
  return {
    async get(runId, seq) {
      const raw = await store.get(key(runId, seq));
      if (raw === null) return null;
      try {
        const parsed = StoredResultSchema.safeParse(JSON.parse(raw));
        return parsed.success ? parsed.data : null;
      } catch {
        return null;
      }
    },
    async save(runId, seq, result) {
      try {
        await store.set(key(runId, seq), JSON.stringify(result), "EX", String(RESULT_TTL_SECONDS));
      } catch (error) {
        reportError(error, "steps.save_result", { runId, seq });
      }
    },
  };
}
