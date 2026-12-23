import { type ConnectionOptions, type Job, Worker } from "bullmq";
import { trackWorkflowJob } from "@repo/metrics";
import { reportError } from "@repo/sentry";
import { EventJobSchema, QUEUES } from "@repo/workflows/queues";
import type { Intake } from "./intake";

/** Consumes `workflow-events`: matches each event against the streamer's workflows and starts runs. */
export function createIntakeWorker(intake: Intake, connection: ConnectionOptions, concurrency: number) {
  return new Worker(
    QUEUES.events,
    async (job: Job) => {
      const started = performance.now();
      const parsed = EventJobSchema.safeParse(job.data);
      if (!parsed.success) {
        reportError(new Error("invalid event job"), "intake.parse", { jobId: job.id });
        trackWorkflowJob(QUEUES.events, "ignored", performance.now() - started);
        return;
      }
      const lastAttempt = job.attemptsMade + 1 >= (job.opts.attempts ?? 1);
      try {
        const result = await intake.handle(parsed.data, lastAttempt);
        trackWorkflowJob(QUEUES.events, result.ignored ? "ignored" : "completed", performance.now() - started);
        return { started: result.started.length, skipped: result.skipped.length };
      } catch (error) {
        trackWorkflowJob(QUEUES.events, lastAttempt ? "failed" : "retried", performance.now() - started);
        throw error;
      }
    },
    { connection, concurrency, autorun: false },
  );
}
