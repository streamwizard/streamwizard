import { type ConnectionOptions, Queue } from "bullmq";
import { QUEUES } from "@repo/workflows/queues";

/**
 * The engine's queues and their job defaults. Completed event jobs are kept a
 * day so a redelivered EventSub message (same job id) is dropped by BullMQ;
 * the deterministic run id catches anything older.
 */
export function createQueues(connection: ConnectionOptions) {
  const events = new Queue(QUEUES.events, {
    connection,
    defaultJobOptions: {
      attempts: 3,
      backoff: { type: "exponential", delay: 2000 },
      removeOnComplete: { age: 24 * 3600, count: 50_000 },
      removeOnFail: { age: 7 * 24 * 3600 },
    },
  });
  const steps = new Queue(QUEUES.steps, {
    connection,
    defaultJobOptions: {
      attempts: 4,
      backoff: { type: "exponential", delay: 5000 },
      removeOnComplete: { age: 3600, count: 50_000 },
      removeOnFail: { age: 7 * 24 * 3600 },
    },
  });
  const maintenance = new Queue(QUEUES.maintenance, {
    connection,
    defaultJobOptions: { attempts: 2, removeOnComplete: { count: 50 }, removeOnFail: { count: 50 } },
  });
  return { events, steps, maintenance };
}

export type EngineQueues = ReturnType<typeof createQueues>;
