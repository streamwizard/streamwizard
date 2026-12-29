import { type ConnectionOptions, type Job, Worker } from "bullmq";
import { trackWorkflowJob } from "@repo/metrics";
import { reportError } from "@repo/sentry";
import { QUEUES } from "@repo/workflows/queues";
import { type PostDeps, postTimer, TimerTurnSchema } from "./post";

/**
 * Twitch counts chat messages per account, and all channels hear the same
 * bot: 20 in 30 seconds where it isn't a mod. Timers can wait, so together
 * they take half of that, and an answer to a viewer never waits for them.
 */
const PACE = { max: 10, duration: 30_000 };

export function createTimersWorker(deps: PostDeps, connection: ConnectionOptions) {
  return new Worker(
    QUEUES.timers,
    async (job: Job) => {
      const started = performance.now();
      const parsed = TimerTurnSchema.safeParse(job.data);
      if (!parsed.success) {
        reportError(new Error("invalid timer job"), "timers.parse", { jobId: job.id });
        trackWorkflowJob(QUEUES.timers, "ignored", performance.now() - started);
        return;
      }
      const context = { timerId: parsed.data.timerId, userId: parsed.data.userId };
      const lastAttempt = job.attemptsMade + 1 >= (job.opts.attempts ?? 1);
      try {
        const outcome = await postTimer(deps, parsed.data, lastAttempt);
        if (outcome.kind === "refused" && outcome.unexpected !== undefined) reportError(outcome.unexpected, "timers.post", context);
        trackWorkflowJob(QUEUES.timers, outcome.kind === "posted" ? "completed" : outcome.kind === "refused" ? "failed" : "ignored", performance.now() - started);
      } catch (error) {
        if (lastAttempt) reportError(error, "timers.gave_up", context);
        trackWorkflowJob(QUEUES.timers, lastAttempt ? "failed" : "retried", performance.now() - started);
        throw error;
      }
    },
    { connection, concurrency: 5, limiter: PACE, autorun: false },
  );
}
