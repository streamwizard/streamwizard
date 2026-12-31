import { type ConnectionOptions, type Job, Worker } from "bullmq";
import { trackWorkflowJob } from "@repo/metrics";
import { reportError } from "@repo/sentry";
import { EventJobSchema, QUEUES } from "@repo/workflows/queues";
import type { Intake } from "./intake";

/** Consumes `workflow-events`: matches each event against the streamer's workflows and starts runs. */
export function createIntakeWorker(intake: Intake, connection: ConnectionOptions, concurrency: number) {
  const worker = new Worker(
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
        // Counts a try the engine stopped in the middle of too, which `attemptsMade` doesn't.
        const retry = job.attemptsStarted > 1;
        const result = await intake.handle(parsed.data, lastAttempt, retry);
        trackWorkflowJob(QUEUES.events, result.ignored ? "ignored" : "completed", performance.now() - started);
        return { started: result.started.length, skipped: result.skipped.length };
      } catch (error) {
        trackWorkflowJob(QUEUES.events, lastAttempt ? "failed" : "retried", performance.now() - started);
        throw error;
      }
    },
    { connection, concurrency, autorun: false },
  );
  worker.on("failed", reportGivenUp);
  return worker;
}

/**
 * Reports an event that gets no more tries: they are used up, or the engine
 * stopped twice while it worked on it (BullMQ then fails the job without
 * calling the worker). A workflow it had not started yet doesn't run for it.
 */
export function reportGivenUp(job: Pick<Job, "id" | "data" | "finishedOn"> | undefined, error: Error): void {
  // BullMQ also says "failed" for a try that is followed by another one.
  if (!job?.finishedOn) return;
  const parsed = EventJobSchema.safeParse(job.data);
  reportError(error, "intake.gave_up", parsed.success ? { userId: parsed.data.userId, event: parsed.data.event.type } : { jobId: job.id });
}
