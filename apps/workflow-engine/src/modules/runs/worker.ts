import { type ConnectionOptions, Job, Worker } from "bullmq";
import { trackWorkflowJob } from "@repo/metrics";
import { reportError } from "@repo/sentry";
import { QUEUES, StepJobSchema } from "@repo/workflows/queues";
import type { Executor } from "./executor";
import { createSharedPlaces } from "./place-table";
import { createPlaceRunner } from "./places";

/**
 * Consumes `workflow-steps`: one job is one step of one run. Retries with
 * backoff are BullMQ's (set on the job when it is queued); the executor is
 * told when the attempt is the last one so it can close the run. The places for
 * steps are shared between streamers (`places.ts`).
 */
export function createStepsWorker(executor: Executor, connection: ConnectionOptions, concurrency: number) {
  const worker: Worker = new Worker(
    QUEUES.steps,
    async (job: Job) => {
      const started = performance.now();
      const parsed = StepJobSchema.safeParse(job.data);
      if (!parsed.success) {
        // A malformed job can never succeed; drop it instead of retrying.
        reportError(new Error("invalid step job"), "steps.parse", { jobId: job.id });
        trackWorkflowJob(QUEUES.steps, "ignored", performance.now() - started);
        return;
      }
      await placed.run(job, parsed.data.userId, async () => {
        const lastAttempt = job.attemptsMade + 1 >= (job.opts.attempts ?? 1);
        try {
          const outcome = await executor.run(parsed.data, lastAttempt, job.attemptsMade + 1);
          if (outcome.unexpected !== undefined) {
            reportError(outcome.unexpected, "steps.run", { runId: parsed.data.runId, nodeId: parsed.data.nodeId });
          }
          trackWorkflowJob(QUEUES.steps, outcome.kind === "finished" && outcome.status === "failed" ? "failed" : "completed", performance.now() - started);
        } catch (error) {
          trackWorkflowJob(QUEUES.steps, lastAttempt ? "failed" : "retried", performance.now() - started);
          throw error;
        }
      });
    },
    { connection, concurrency, autorun: false },
  );
  const placed = createPlaceRunner({
    shared: createSharedPlaces(worker, concurrency),
    callBack: async (jobId) => {
      const job = await Job.fromId(worker, jobId);
      const called = job ? await job.promote().then(() => true, () => false) : false;
      // To the front: behind a long queue it would come after its place is no longer kept, and be set aside again and again.
      if (called) await job?.changePriority({ lifo: true }).catch(() => {});
      return called;
    },
  });
  worker.on("failed", (job, error) => void closeGivenUp(executor, job, error));
  worker.once("ready", placed.start);
  worker.once("closing", placed.stop);
  return worker;
}

/**
 * Ends the run of a job that gets no more tries: they are used up, or the
 * engine stopped twice while it worked on the job (BullMQ then fails it without
 * calling the worker). Never throws. A run it can't close is left to the hourly
 * clean-up (modules/maintenance).
 */
export async function closeGivenUp(
  executor: Pick<Executor, "giveUp">,
  job: Pick<Job, "id" | "data" | "finishedOn"> | undefined,
  error: Error,
): Promise<void> {
  // BullMQ also says "failed" for a try that is followed by another one.
  if (!job?.finishedOn) return;
  const parsed = StepJobSchema.safeParse(job.data);
  if (!parsed.success) return reportError(error, "steps.gave_up", { jobId: job.id });
  const context = { runId: parsed.data.runId, nodeId: parsed.data.nodeId };
  reportError(error, "steps.gave_up", context);
  try {
    await executor.giveUp(parsed.data);
  } catch (closeError) {
    reportError(closeError, "steps.close_run", context);
  }
}
