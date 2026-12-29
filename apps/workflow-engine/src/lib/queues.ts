import { type ConnectionOptions, Queue } from "bullmq";
import { EVENT_JOB_OPTIONS, QUEUES } from "@repo/workflows/queues";

/**
 * The engine's queues and their job defaults. Completed event jobs are kept a
 * day so a redelivered EventSub message (same job id) is dropped by BullMQ;
 * the deterministic run id catches anything older.
 */
export function createQueues(connection: ConnectionOptions) {
  const events = new Queue(QUEUES.events, { connection, defaultJobOptions: EVENT_JOB_OPTIONS });
  const steps = new Queue(QUEUES.steps, {
    connection,
    defaultJobOptions: {
      // About 5 minutes. A step's own failure gives up sooner (runs/executor).
      attempts: 7,
      backoff: { type: "exponential", delay: 5000 },
      removeOnComplete: { age: 3600, count: 50_000 },
      removeOnFail: { age: 7 * 24 * 3600 },
    },
  });
  const maintenance = new Queue(QUEUES.maintenance, {
    connection,
    defaultJobOptions: { attempts: 5, backoff: { type: "exponential", delay: 5000 }, removeOnComplete: { count: 50 }, removeOnFail: { count: 50 } },
  });
  const timers = new Queue(QUEUES.timers, {
    connection,
    // Gone when it's done: a turn that didn't go through must be able to come again.
    defaultJobOptions: { attempts: 4, backoff: { type: "exponential", delay: 5000 }, removeOnComplete: true, removeOnFail: true },
  });
  const queueTurns = new Queue(QUEUES.queueTurns, {
    connection,
    // Kept for longer than anybody hands in the same turn, so chat hears it once.
    defaultJobOptions: { attempts: 4, backoff: { type: "exponential", delay: 2000 }, removeOnComplete: { age: 3600 }, removeOnFail: { age: 3600 } },
  });
  return { events, steps, maintenance, timers, queueTurns };
}

export type EngineQueues = ReturnType<typeof createQueues>;
