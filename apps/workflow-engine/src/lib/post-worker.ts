import { type ConnectionOptions, type Job, Worker, type WorkerOptions } from "bullmq";
import { trackWorkflowJob } from "@repo/metrics";
import { reportError } from "@repo/sentry";
import type { z } from "zod";

/** `unexpected`: what went wrong when that isn't an everyday no from Twitch. */
export type PostOutcome = { kind: "posted" | "not_now" } | { kind: "refused"; unexpected?: unknown };

type PostWorker<S extends z.ZodType> = {
  queue: string;
  /** Names it in Sentry. */
  name: string;
  schema: S;
  /** Throws to be tried again. */
  post(job: z.infer<S>, lastAttempt: boolean): Promise<PostOutcome>;
  /** The ids that go with a report. */
  about(job: z.infer<S>): Record<string, string>;
} & Pick<WorkerOptions, "limiter">;

/** A worker for what the engine says in chat by itself, without a workflow. */
export function createPostWorker<S extends z.ZodType>({ queue, name, schema, post, about, limiter }: PostWorker<S>, connection: ConnectionOptions) {
  return new Worker(
    queue,
    async (job: Job) => {
      const started = performance.now();
      const parsed = schema.safeParse(job.data);
      if (!parsed.success) {
        reportError(new Error(`invalid ${queue} job`), `${name}.parse`, { jobId: job.id });
        trackWorkflowJob(queue, "ignored", performance.now() - started);
        return;
      }
      const lastAttempt = job.attemptsMade + 1 >= (job.opts.attempts ?? 1);
      try {
        const outcome = await post(parsed.data, lastAttempt);
        if (outcome.kind === "refused" && outcome.unexpected !== undefined) reportError(outcome.unexpected, `${name}.post`, about(parsed.data));
        trackWorkflowJob(queue, outcome.kind === "posted" ? "completed" : outcome.kind === "refused" ? "failed" : "ignored", performance.now() - started);
      } catch (error) {
        if (lastAttempt) reportError(error, `${name}.gave_up`, about(parsed.data));
        trackWorkflowJob(queue, lastAttempt ? "failed" : "retried", performance.now() - started);
        throw error;
      }
    },
    { connection, concurrency: 5, limiter, autorun: false },
  );
}
