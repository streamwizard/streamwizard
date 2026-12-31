import { z } from "zod";
import { type NeutralEvent, NeutralEventSchema } from "./events/types";
import { StepOutputValueSchema } from "./step-outputs";

/**
 * BullMQ queue names and job payloads, shared by the producers (the
 * Twitch bot, the Discord bot and the engine itself) and the workflow engine. Every job
 * is parsed with these schemas on the way in.
 */

export const QUEUES = {
  /** Neutral events from the bots → intake worker. */
  events: "workflow-events",
  /** One job per step of a run → runs worker. */
  steps: "workflow-steps",
  /** Repeatable housekeeping (retention, orphan check). */
  maintenance: "workflow-maintenance",
  /** Messages of the streamers' timers, at a fixed pace. */
  timers: "chat-timers",
  /** Telling chat, and the workflows, whose turn it is in a viewer queue. */
  queueTurns: "queue-turns",
} as const;

/** A run started by a message within seconds of our own send counts one level deeper; deeper than this is skipped. */
export const MAX_CHAIN_DEPTH = 3;

/** Namespace for run ids: uuidv5(namespace, `${workflowId}:${eventJobId}`), so a duplicate event never starts a second run. */
export const RUN_ID_NAMESPACE = "6f1f7b2a-3c0e-4f43-9a51-6a3f0c1d2e7b";

const uuid = z.guid();

export const EventJobSchema = z.object({
  event: NeutralEventSchema,
  /** The StreamWizard user who owns the broadcaster. */
  userId: uuid,
  chainDepth: z.number().int().min(0).max(10).default(0),
  /** "Try it": runs only `workflowId`, chat messages tagged [test]. */
  test: z.boolean().default(false),
  workflowId: uuid.optional(),
});
export type EventJob = z.infer<typeof EventJobSchema>;

/** Values earlier steps produced, keyed by node id. Kept small: they travel in every step job. */
export const StepOutputsSchema = z
  .record(z.string().max(40), z.record(z.string().max(60), StepOutputValueSchema))
  .refine((outputs) => Object.keys(outputs).length <= 100);
export type StepOutputs = z.infer<typeof StepOutputsSchema>;

/** Most jobs one run may take, retries of a step included: a hard stop for a step Twitch keeps putting off. */
export const MAX_RUN_JOBS = 200;

/** How many events that ended a wait a run remembers. An event is tried again for minutes only, so the last few do. */
export const ENDED_WAITS_KEPT = 10;

export const StepJobSchema = z.object({
  runId: uuid,
  workflowId: uuid,
  userId: uuid,
  /** The revision the run started on; edits apply from the next trigger. */
  version: z.number().int().min(1),
  /** The type of the trigger that started the run ("twitch.raid"). */
  trigger: z.string().min(1).max(100),
  nodeId: z.string().min(1).max(40),
  /** 1 for the first step after the trigger; also goes up when a step runs again later (a Twitch cooldown). */
  seq: z.number().int().min(1).max(MAX_RUN_JOBS),
  /** Steps this run has done so far: the plan's step budget. End and running a step again don't count. */
  stepsTaken: z.number().int().min(0).max(MAX_RUN_JOBS).default(0),
  /** Times this step already ran in this run and was put off (a Twitch cooldown); 0 again for the next step. */
  tries: z.number().int().min(0).max(MAX_RUN_JOBS).default(0),
  chainDepth: z.number().int().min(0).max(10),
  test: z.boolean(),
  event: NeutralEventSchema,
  outputs: StepOutputsSchema,
  /** The steps that failed while the run went on, and the ones skipped because they needed those: a later step that needs their values is skipped too. */
  failed: z.array(z.string().max(40)).max(100).optional(),
  /** The events (`eventJobId`) that ended this run's last waits: handled again, they must not end the next one. */
  endedWaits: z.array(z.string().max(300)).max(ENDED_WAITS_KEPT).optional(),
  /** Set on the job that moves a "Wait for" step on: the event came, or the time ran out. */
  resume: z
    .object({
      waitId: uuid,
      outcome: z.enum(["happened", "timeout"]),
      /** What the event gave: the step's outputs, or for a photo of the stream its key or why there is none. */
      values: z.record(z.string().max(40), z.string().max(1000)).optional(),
    })
    .optional(),
});
export type StepJob = z.infer<typeof StepJobSchema>;

/** BullMQ custom ids can't contain ":" and must not be plain integers. */
function safeId(...parts: (string | number)[]): string {
  return parts.map((part) => String(part).replace(/[^A-Za-z0-9_-]/g, "-")).join("_");
}

/** Dedupe key for an event: a redelivered EventSub message gets the same id and BullMQ drops it. */
export function eventJobId(event: Pick<NeutralEvent, "provider" | "id">): string {
  return safeId("evt", event.provider, event.id);
}

export function stepJobId(runId: string, seq: number): string {
  return safeId("step", runId, seq);
}

/**
 * Job options for the workflow-events queue, the same wherever a job is
 * added (the bot, rest-api, the engine). Completed jobs are kept a day so a
 * redelivered event (same job id) is dropped by BullMQ.
 */
export const EVENT_JOB_OPTIONS = {
  // About 4 minutes, so a database that is away for a moment loses nothing.
  attempts: 8,
  backoff: { type: "exponential", delay: 2000 },
  removeOnComplete: { age: 24 * 3600, count: 50_000 },
  removeOnFail: { age: 7 * 24 * 3600 },
} as const;
