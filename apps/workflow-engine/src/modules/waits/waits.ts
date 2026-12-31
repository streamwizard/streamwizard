import type { Json } from "@repo/supabase";
import { eventActor } from "@repo/workflows/events/person";
import type { NeutralEvent } from "@repo/workflows/events/types";
import { ENDED_WAITS_KEPT, type EventJob, eventJobId, type StepJob, StepJobSchema, stepJobId } from "@repo/workflows/queues";
import { WaitMatchSchema, waitMatches, waitValues } from "@repo/workflows/waits/waits";
import { z } from "zod";
import type { CounterStore } from "@/modules/limits/rate";

/**
 * "Wait for something to happen", engine side. A waiting run has a
 * workflow_waits row (what it waits for, until when) and its step job kept in
 * Redis, so it can carry on later. An event that matches moves the run on down
 * "It happened"; the timeout job moves it on down "Time ran out".
 *
 * Only one of them does: whoever sets the wait's claim in Redis first. The
 * claim says who won and, for an event, holds the job it wants queued. So a
 * failure after the claim isn't the end of the run: the timeout job knows its
 * own claim when it is retried, and an event's job is queued by whoever finds
 * it still waiting there (the event's retry, another event, the timeout).
 */

export type WaitDeps = {
  /** The open waits for this event type that are for anyone or for this person (null: the event has no person). */
  openFor(userId: string, topic: string, personId: string | null): Promise<{ id: string; match: Json }[]>;
  /** Closes the wait's row. True when it was still open. */
  consume(waitId: string): Promise<boolean>;
  store: Pick<CounterStore, "get" | "set">;
  enqueue(job: StepJob, jobId: string): Promise<void>;
  dropTimeout(jobId: string): Promise<void>;
};

const jobKey = (waitId: string) => `wf:wait:${waitId}`;
const claimKey = (waitId: string) => `wf:wait:${waitId}:claim`;

/** Longer than the longest wait (24 h), so the timeout job still finds an event's claim. */
const CLAIM_TTL_SECONDS = 2 * 24 * 60 * 60;
/** The claim's value once the timeout job has it. */
const TIMEOUT = "timeout";
/** The claim's value once the event's job is queued. */
const QUEUED = "queued";
/** The claim's value while an event has it and its job isn't queued yet. */
const EventClaimSchema = z.object({ job: StepJobSchema, jobId: z.string().min(1) });

/** Keeps the waiting step's job until a little after the wait ends. */
export async function keepWaitingJob(store: WaitDeps["store"], waitId: string, job: StepJob, seconds: number): Promise<void> {
  await store.set(jobKey(waitId), JSON.stringify(job), "EX", String(seconds + 3600));
}

function parseStored<T>(schema: z.ZodType<T>, raw: string | null): T | null {
  if (raw === null) return null;
  try {
    const parsed = schema.safeParse(JSON.parse(raw));
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}

/** Sets the claim unless someone has it already. True when this call set it. */
async function claim(store: WaitDeps["store"], waitId: string, value: string): Promise<boolean> {
  return (await store.set(claimKey(waitId), value, "EX", String(CLAIM_TTL_SECONDS), "NX")) !== null;
}

/** Queues the job of the event that has the claim, if that isn't done yet. False when no event has it. */
async function queueClaimedEvent(deps: Pick<WaitDeps, "store" | "enqueue">, waitId: string): Promise<boolean> {
  const held = await deps.store.get(claimKey(waitId));
  if (held === QUEUED) return true;
  if (held === TIMEOUT) return false;
  const next = parseStored(EventClaimSchema, held);
  if (!next) return false;
  // Two callers may get here at once; the job id is the same, so BullMQ keeps one.
  await deps.enqueue(next.job, next.jobId);
  await deps.store.set(claimKey(waitId), QUEUED, "EX", String(CLAIM_TTL_SECONDS));
  return true;
}

/**
 * The timeout job asks whether the run goes down "Time ran out": true when it
 * has the claim, from this try or an earlier one. When an event has it, this
 * makes sure the event's job is queued.
 */
export async function claimTimeout(deps: Pick<WaitDeps, "consume" | "store" | "enqueue">, waitId: string): Promise<boolean> {
  // A new claim on a row that is closed already: the wait is long over.
  if (await claim(deps.store, waitId, TIMEOUT)) return deps.consume(waitId);
  if ((await deps.store.get(claimKey(waitId))) === TIMEOUT) return true;
  await queueClaimedEvent(deps, waitId);
  return false;
}

/** The job that moves a waiting run on because the event came. Its id differs from the timeout's. */
export function happenedJob(waiting: StepJob, waitId: string, event: NeutralEvent): { job: StepJob; jobId: string } {
  const seq = waiting.seq + 1;
  const endedWaits = [...(waiting.endedWaits ?? []), eventJobId(event)].slice(-ENDED_WAITS_KEPT);
  return {
    job: { ...waiting, seq, endedWaits, resume: { waitId, outcome: "happened", values: waitValues(event) } },
    jobId: `${stepJobId(waiting.runId, seq)}_event`,
  };
}

/**
 * Moves on every run of this user waiting for this event. Real events only:
 * a Try it sample never ends a wait. Returns how many runs it moved on.
 */
export async function resumeWaitingRuns(deps: WaitDeps, job: EventJob): Promise<number> {
  if (job.test) return 0;
  let moved = 0;
  for (const wait of await deps.openFor(job.userId, job.event.type, eventActor(job.event)?.id ?? null)) {
    const match = WaitMatchSchema.safeParse(wait.match);
    if (!match.success || !waitMatches(match.data, job.event)) continue;
    // Without its job an event can't move the run on; the wait stays free for the timeout.
    const waiting = parseStored(StepJobSchema, await deps.store.get(jobKey(wait.id)));
    if (!waiting) continue;
    // Nor can the event that started the run or ended an earlier wait of it, handled again after something failed.
    if ([eventJobId(waiting.event), ...(waiting.endedWaits ?? [])].includes(eventJobId(job.event))) continue;
    await claim(deps.store, wait.id, JSON.stringify(happenedJob(waiting, wait.id, job.event)));
    if (!(await queueClaimedEvent(deps, wait.id))) continue;
    // Closed only now: until the job is queued, a retry of this event must find the row.
    await deps.consume(wait.id);
    // The timeout job has nothing left to do; it would find the wait claimed anyway.
    await deps.dropTimeout(stepJobId(waiting.runId, waiting.seq + 1)).catch(() => undefined);
    moved++;
  }
  return moved;
}
