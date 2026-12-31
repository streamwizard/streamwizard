import { type ConnectionOptions, type Job, type Queue, Worker } from "bullmq";
import { trackWorkflowJob } from "@repo/metrics";
import { reportError } from "@repo/sentry";
import { QUEUES } from "@repo/workflows/queues";

/**
 * Housekeeping on the maintenance queue (BullMQ job schedulers, so one
 * replica runs each tick however many are up):
 * - retention (daily): delete run history past each owner's plan retention, in batches,
 *   the versions past the last 10 a run kept in use, the op ids that make a
 *   saved value step write once (older than two days) and viewer values nobody
 *   touched for a year;
 * - orphans (hourly): runs still "running" long after any step could be
 *   pending lost their Redis job; mark them failed so the history says so. A
 *   run that waits is left alone: a wait lasts 24 hours at most, and a run only
 *   counts as lost after 26 hours without a new step;
 * - plan limits (hourly): switch off workflows over their owner's plan limit;
 * - schedule (every minute): start the "On a schedule" workflows due now;
 * - timers (every minute): give the streamers' chat timers their turn;
 * - viewer queues (every minute): close and empty the ones of streams that are over, and
 *   tell chat whose turn it is when that got lost.
 */

const RETENTION_BATCH = 5000;
/** Upper bound on batches per tick, so one bad day can't loop forever. */
const RETENTION_MAX_BATCHES = 50;

type MaintenanceDeps = {
  purgeExpiredRuns(limit: number): Promise<number>;
  pruneRevisions(): Promise<number>;
  purgeState(): Promise<number>;
  failOrphanedRuns(): Promise<number>;
  switchOffOverLimit(): Promise<number>;
  /** Queues the schedules due up to the minute the tick was planned for (schedules/tick). */
  scheduleTick(planned: Date): Promise<void>;
  /** Gives the timers of the live channels their turn (timers/tick). */
  timerTick(): Promise<void>;
  queueTick(): Promise<void>;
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

/** The daily clean-ups. One that fails doesn't stop the ones after it, but it does fail the job, so all of them are tried again. */
export async function runCleanUps(deps: Pick<MaintenanceDeps, "purgeExpiredRuns" | "pruneRevisions" | "purgeState">): Promise<void> {
  const failures: unknown[] = [];
  const attempt = (cleanUp: () => Promise<number>) => cleanUp().catch((error: unknown) => void failures.push(error));
  const deleted = await attempt(() => runRetention(deps));
  const versions = await attempt(() => deps.pruneRevisions());
  const state = await attempt(() => deps.purgeState());

  if (failures.length > 0) {
    // The worker reports the one thrown here.
    for (const error of failures.slice(1)) reportError(error, "maintenance.run", { job: "retention" });
    throw failures[0];
  }
  console.log(`[maintenance] retention deleted ${deleted} run(s), ${versions} old version(s) and ${state} saved value row(s)`);
}

/**
 * Registers the schedules. Idempotent: upsert replaces an existing schedule
 * with the same id. It also drops the job that schedule had waiting, so the
 * tick runs once right away for the minutes the restart took.
 */
export async function scheduleMaintenance(queue: Pick<Queue, "add" | "upsertJobScheduler">): Promise<void> {
  await queue.upsertJobScheduler("workflow-retention", { pattern: "17 3 * * *" }, { name: "retention" });
  await queue.upsertJobScheduler("workflow-orphans", { pattern: "47 * * * *" }, { name: "orphans" });
  await queue.upsertJobScheduler("workflow-plan-limits", { pattern: "23 * * * *" }, { name: "plan-limits" });
  await queue.upsertJobScheduler("workflow-schedule-tick", { pattern: "* * * * *" }, { name: "schedule" });
  await queue.upsertJobScheduler("workflow-timer-tick", { pattern: "* * * * *" }, { name: "timers" });
  await queue.upsertJobScheduler("workflow-queue-tick", { pattern: "* * * * *" }, { name: "viewer-queues" });
  await queue.add("schedule", {});
}

/**
 * When the job scheduler planned a job to run. A scheduler's job is made while
 * the previous one runs, so `timestamp` is a tick too early; BullMQ keeps the
 * planned time in `opts.prevMillis`, unchanged when the job starts late or is retried.
 */
export function plannedTime(job: Pick<Job, "timestamp"> & { opts: Pick<Job["opts"], "delay" | "prevMillis"> }): Date {
  return new Date(job.opts.prevMillis ?? job.timestamp + (job.opts.delay ?? 0));
}

export function createMaintenanceWorker(deps: MaintenanceDeps, connection: ConnectionOptions) {
  return new Worker(
    QUEUES.maintenance,
    async (job) => {
      const started = performance.now();
      try {
        if (job.name === "retention") {
          await runCleanUps(deps);
        } else if (job.name === "plan-limits") {
          const off = await deps.switchOffOverLimit();
          if (off > 0) console.log(`[maintenance] switched off ${off} workflow(s) over their plan limit`);
        } else if (job.name === "schedule") {
          // The minute the job was planned for, so a tick that starts a few seconds late still counts as that minute.
          await deps.scheduleTick(plannedTime(job));
        } else if (job.name === "timers") {
          await deps.timerTick();
        } else if (job.name === "viewer-queues") {
          await deps.queueTick();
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
