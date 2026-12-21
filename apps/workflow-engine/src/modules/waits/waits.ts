import type { Json } from "@repo/supabase";
import { eventPerson } from "@repo/workflows/events/person";
import type { NeutralEvent } from "@repo/workflows/events/types";
import { type EventJob, type StepJob, StepJobSchema, stepJobId } from "@repo/workflows/queues";
import { WaitMatchSchema, waitMatches, waitValues } from "@repo/workflows/waits/waits";
import type { CounterStore } from "@/modules/limits/rate";

/**
 * "Wait for something to happen", engine side. A waiting run has a
 * workflow_waits row (what it waits for, until when) and its step job kept in
 * Redis, so it can carry on later. An event that matches claims the row and
 * queues the run's next job down "It happened"; the timeout job claims it and
 * goes down "Time ran out". Only one of them gets the claim.
 */

export type WaitDeps = {
  /** The open waits for this event type that are for anyone or for this person (null: the event has no person). */
  openFor(userId: string, topic: string, personId: string | null): Promise<{ id: string; match: Json }[]>;
  consume(waitId: string): Promise<boolean>;
  store: Pick<CounterStore, "get" | "set">;
};

const jobKey = (waitId: string) => `wf:wait:${waitId}`;

/** Keeps the waiting step's job until a little after the wait ends. */
export async function keepWaitingJob(store: WaitDeps["store"], waitId: string, job: StepJob, seconds: number): Promise<void> {
  await store.set(jobKey(waitId), JSON.stringify(job), "EX", String(seconds + 3600));
}

async function waitingJob(store: WaitDeps["store"], waitId: string): Promise<StepJob | null> {
  const raw = await store.get(jobKey(waitId));
  if (raw === null) return null;
  try {
    const parsed = StepJobSchema.safeParse(JSON.parse(raw));
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}

/** The job that moves a waiting run on because the event came. Its id differs from the timeout's. */
export function happenedJob(waiting: StepJob, waitId: string, event: NeutralEvent): { job: StepJob; jobId: string } {
  const seq = waiting.seq + 1;
  return {
    job: { ...waiting, seq, resume: { waitId, outcome: "happened", values: waitValues(event) } },
    jobId: `${stepJobId(waiting.runId, seq)}_event`,
  };
}

/**
 * Moves on every run of this user waiting for this event. Real events only:
 * a Try it sample never ends a wait. Returns how many runs it moved on.
 */
export async function resumeWaitingRuns(
  deps: WaitDeps & { enqueue(job: StepJob, jobId: string): Promise<void>; dropTimeout(jobId: string): Promise<void> },
  job: EventJob,
): Promise<number> {
  if (job.test) return 0;
  let moved = 0;
  for (const wait of await deps.openFor(job.userId, job.event.type, eventPerson(job.event)?.id ?? null)) {
    const match = WaitMatchSchema.safeParse(wait.match);
    if (!match.success || !waitMatches(match.data, job.event)) continue;
    if (!(await deps.consume(wait.id))) continue;
    const waiting = await waitingJob(deps.store, wait.id);
    if (!waiting) continue;
    const next = happenedJob(waiting, wait.id, job.event);
    await deps.enqueue(next.job, next.jobId);
    // The timeout job has nothing left to do; it would find the wait claimed anyway.
    await deps.dropTimeout(stepJobId(waiting.runId, waiting.seq + 1)).catch(() => undefined);
    moved++;
  }
  return moved;
}
