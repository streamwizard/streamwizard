import { Queue } from "bullmq";
import { reportError } from "@repo/sentry";
import { createReportThrottle, errorFingerprint } from "@repo/sentry/throttle";
import { supabase } from "@repo/supabase";
import { listActiveWorkflowEventTypes } from "@repo/supabase/queries/workflows/triggers";
import { TtlCache } from "@repo/ttl-cache";
import { QUEUES } from "@repo/workflows/queues";
import { resolveUserId } from "../../functions/resolveUserId";
import { env } from "../../lib/env";
import { createWorkflowIntake, type TwitchNotificationInput } from "./intake";

/**
 * The live workflow intake: on when REDIS_URL is set. Which event types a
 * streamer has workflows for is cached 30 s (a new workflow can take that
 * long to start firing); a streamer with none is the common case.
 */

const eventTypes = new TtlCache<string[]>({ ttlMs: 30_000, maxEntries: 20_000 });
// A broken Redis or a schema change fails on every event: report once an hour per kind.
const allowReport = createReportThrottle({ intervalMs: 60 * 60_000 });

function create() {
  if (!env.REDIS_URL) return null;
  const queue = new Queue(QUEUES.events, {
    connection: { url: env.REDIS_URL, maxRetriesPerRequest: 3, enableOfflineQueue: false },
    defaultJobOptions: {
      attempts: 3,
      backoff: { type: "exponential", delay: 2000 },
      removeOnComplete: { age: 24 * 3600, count: 50_000 },
      removeOnFail: { age: 7 * 24 * 3600 },
    },
  });
  const intake = createWorkflowIntake({
    resolveUserId,
    activeEventTypes: async (userId) => (await eventTypes.fetch(userId, () => listActiveWorkflowEventTypes(supabase, userId))) ?? [],
    queue: async (job, jobId) => {
      await queue.add("event", job, { jobId });
    },
  });
  return {
    /** Never throws: a workflow problem must not hold up the overlay or chat handlers. */
    async send(n: TwitchNotificationInput): Promise<void> {
      try {
        await intake.handle(n);
      } catch (error) {
        if (allowReport(`${n.subscriptionType} ${errorFingerprint(error)}`)) {
          reportError(error, "workflows.intake", { type: n.subscriptionType, broadcasterId: n.broadcasterId });
        }
      }
    },
    close: () => queue.close(),
  };
}

export const workflowIntake = create();
