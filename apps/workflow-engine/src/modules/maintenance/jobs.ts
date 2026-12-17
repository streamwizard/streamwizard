import { type ConnectionOptions, type Queue, Worker } from "bullmq";
import { trackWorkflowJob } from "@repo/metrics";
import { reportError } from "@repo/sentry";
import { QUEUES } from "@repo/workflows/queues";

/**
 * Daily housekeeping on the maintenance queue (BullMQ job schedulers, so one
 * replica runs each tick however many are up):
 * - retention: delete run history past each owner's plan retention, in batches;
 * - orphans: runs still "running" long after any step could be pending lost
 *   their Redis job; mark them failed so the history says so.
 */

const RETENTION_BATCH = 5000;
/** Upper bound on batches per tick, so one bad day can't loop forever. */
const RETENTION_MAX_BATCHES = 50;

type MaintenanceDeps = {
  purgeExpiredRuns(limit: number): Promise<number>;
  failOrphanedRuns(): Promise<number>;
};

export async function runRetention(deps: MaintenanceDeps): Promise<number> {
  let total = 0;
  for (let i = 0; i < RETENTION_MAX_BATCHES; i++) {
    const deleted = await deps.purgeExpiredRuns(RETENTION_BATCH);
    total += deleted;
    if (deleted < RETENTION_BATCH) break;
  }
  return total;
}

/** Registers the schedules. Idempotent: upsert replaces an existing schedule with the same id. */
export async function scheduleMaintenance(queue: Queue): Promise<void> {
  await queue.upsertJobScheduler("workflow-retention", { pattern: "17 3 * * *" }, { name: "retention" });
  await queue.upsertJobScheduler("workflow-orphans", { pattern: "47 3 * * *" }, { name: "orphans" });
}

export function createMaintenanceWorker(deps: MaintenanceDeps, connection: ConnectionOptions) {
  return new Worker(
    QUEUES.maintenance,
    async (job) => {
      const started = performance.now();
      try {
        if (job.name === "retention") {
          const deleted = await runRetention(deps);
          console.log(`[maintenance] retention deleted ${deleted} run(s)`);
        } else if (job.name === "orphans") {
          const failed = await deps.failOrphanedRuns();
          if (failed > 0) console.warn(`[maintenance] marked ${failed} orphaned run(s) as failed`);
        }
        trackWorkflowJob(QUEUES.maintenance, "completed", performance.now() - started);
      } catch (error) {
        reportError(error, "maintenance.run", { job: job.name });
        trackWorkflowJob(QUEUES.maintenance, "failed", performance.now() - started);
        throw error;
      }
    },
    { connection, concurrency: 1, autorun: false },
  );
}
