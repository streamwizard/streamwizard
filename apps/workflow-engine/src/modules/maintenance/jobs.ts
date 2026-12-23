import { type ConnectionOptions, type Job, type Queue, Worker } from "bullmq";
import { trackWorkflowJob } from "@repo/metrics";
import { reportError } from "@repo/sentry";
import { QUEUES } from "@repo/workflows/queues";

/**
 * Daily housekeeping on the maintenance queue (BullMQ job schedulers, so one
 * replica runs each tick however many are up):
 * - retention: delete run history past each owner's plan retention, in batches,
 *   and the versions past the last 10 a run kept in use;
 * - orphans: runs still "running" long after any step could be pending lost
 *   their Redis job; mark them failed so the history says so;
 * - plan limits (hourly): switch off workflows over their owner's plan limit;
 * - schedule (every minute): start the "On a schedule" workflows due now.
 */

const RETENTION_BATCH = 5000;
/** Upper bound on batches per tick, so one bad day can't loop forever. */
const RETENTION_MAX_BATCHES = 50;

/** A tick's retries take a bit over a minute. */
const MISSED_TICK_MS = 5 * 60_000;

type MaintenanceDeps = {
  purgeExpiredRuns(limit: number): Promise<number>;
  pruneRevisions(): Promise<number>;
  failOrphanedRuns(): Promise<number>;
  switchOffOverLimit(): Promise<number>;
  /** Queues the schedules due in the minute `now` falls in (schedules/tick). */
  scheduleTick(now: Date): Promise<number>;
};

export async function runRetention(deps: Pick<MaintenanceDeps, "purgeExpiredRuns">): Promise<number> {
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
  await queue.upsertJobScheduler("workflow-plan-limits", { pattern: "23 * * * *" }, { name: "plan-limits" });
  await queue.upsertJobScheduler("workflow-schedule-tick", { pattern: "* * * * *" }, { name: "schedule" });
}

/**
 * When the job scheduler planned a job to run. A scheduler's job is made while
 * the previous one runs, so `timestamp` is a tick too early; BullMQ keeps the
 * planned time in `opts.prevMillis`, unchanged when the job starts late or is retried.
 */
export function plannedTime(job: Pick<Job, "timestamp"> & { opts: Pick<Job["opts"], "delay" | "prevMillis"> }): Date {
  return new Date(job.opts.prevMillis ?? job.timestamp + (job.opts.delay ?? 0));
}

/** A tick from before the engine was down: a schedule that starts hours late is worse than one that is skipped. */
export function isMissed(planned: Date, now: number = Date.now()): boolean {
  return now - planned.getTime() > MISSED_TICK_MS;
}

export function createMaintenanceWorker(deps: MaintenanceDeps, connection: ConnectionOptions) {
  return new Worker(
    QUEUES.maintenance,
    async (job) => {
      const started = performance.now();
      try {
        if (job.name === "retention") {
          const deleted = await runRetention(deps);
          const versions = await deps.pruneRevisions();
          console.log(`[maintenance] retention deleted ${deleted} run(s) and ${versions} old version(s)`);
        } else if (job.name === "plan-limits") {
          const off = await deps.switchOffOverLimit();
          if (off > 0) console.log(`[maintenance] switched off ${off} workflow(s) over their plan limit`);
        } else if (job.name === "schedule") {
          // The minute the job was planned for, so a tick that starts a few seconds late still counts as that minute.
          const planned = plannedTime(job);
          if (!isMissed(planned)) await deps.scheduleTick(planned);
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
