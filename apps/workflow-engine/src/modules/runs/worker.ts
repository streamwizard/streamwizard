import { type ConnectionOptions, type Job, Worker } from "bullmq";
import { trackWorkflowJob } from "@repo/metrics";
import { reportError } from "@repo/sentry";
import { QUEUES, StepJobSchema } from "@repo/workflows/queues";
import type { Executor } from "./executor";

/**
 * Consumes `workflow-steps`: one job is one step of one run. Retries with
 * backoff are BullMQ's (set on the job when it is queued); the executor is
 * told when the attempt is the last one so it can close the run.
 */
export function createStepsWorker(executor: Executor, connection: ConnectionOptions, concurrency: number) {
  return new Worker(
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
      const lastAttempt = job.attemptsMade + 1 >= (job.opts.attempts ?? 1);
      try {
        const outcome = await executor.run(parsed.data, lastAttempt, job.attemptsMade + 1);
        if (outcome.kind === "finished" && outcome.unexpected !== undefined) {
          reportError(outcome.unexpected, "steps.run", { runId: parsed.data.runId, nodeId: parsed.data.nodeId });
        }
        trackWorkflowJob(QUEUES.steps, outcome.kind === "finished" && outcome.status === "failed" ? "failed" : "completed", performance.now() - started);
      } catch (error) {
        trackWorkflowJob(QUEUES.steps, "retried", performance.now() - started);
        throw error;
      }
    },
    { connection, concurrency, autorun: false },
  );
}
