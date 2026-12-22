import { reportError } from "@repo/sentry";
import { createReportThrottle, errorFingerprint } from "@repo/sentry/throttle";
import { listActiveWorkflowEventTypes } from "@repo/supabase/queries/workflows/triggers";
import { TtlCache } from "@repo/ttl-cache";
import type { NeutralEvent } from "@repo/workflows/events/types";
import { EVENT_JOB_OPTIONS, QUEUES } from "@repo/workflows/queues";
import { Queue } from "bullmq";
import { createWorkflowIntake, type TwitchNotificationInput } from "./intake";

/**
 * The live workflow intake for a service: the workflow-events queue in Redis,
 * plus a 30 s cache of which event types each streamer has workflows or
 * waiting runs for (a new workflow can take that long to start firing; a
 * streamer with none is the common case). Never throws into the caller: a workflow problem must not
 * hold up the overlay, chat or stream handlers.
 */

export type LiveWorkflowIntakeOptions = {
  /** The engine's Redis. Unset: no intake (returns null). */
  redisUrl: string | undefined;
  /** Service-role client, to read which event types have workflows or waiting runs. */
  client: Parameters<typeof listActiveWorkflowEventTypes>[0];
  resolveUserId(broadcasterId: string): Promise<string | null>;
  /** Tag for Sentry and logs: "bot", "rest-api". */
  source: string;
};

export function createLiveWorkflowIntake(options: LiveWorkflowIntakeOptions) {
  if (!options.redisUrl) return null;
  const eventTypes = new TtlCache<string[]>({ ttlMs: 30_000, maxEntries: 20_000 });
  // A broken Redis or a schema change fails on every event: report once an hour per kind.
  const allowReport = createReportThrottle({ intervalMs: 60 * 60_000 });
  const queue = new Queue(QUEUES.events, {
    connection: { url: options.redisUrl, maxRetriesPerRequest: 3, enableOfflineQueue: false },
    defaultJobOptions: EVENT_JOB_OPTIONS,
  });
  const intake = createWorkflowIntake({
    resolveUserId: options.resolveUserId,
    activeEventTypes: async (userId) => (await eventTypes.fetch(userId, () => listActiveWorkflowEventTypes(options.client, userId))) ?? [],
    queue: async (job, jobId) => {
      await queue.add("event", job, { jobId });
    },
  });

  async function guarded(kind: string, broadcasterId: string, work: () => Promise<boolean>): Promise<void> {
    try {
      await work();
    } catch (error) {
      if (allowReport(`${kind} ${errorFingerprint(error)}`)) {
        reportError(error, "workflows.intake", { source: options.source, type: kind, broadcasterId });
      }
    }
  }

  return {
    /** An EventSub notification (the bot). */
    send: (n: TwitchNotificationInput) => guarded(n.subscriptionType, n.broadcasterId, () => intake.handleTwitch(n)),
    /** A neutral event built by the caller (rest-api's stream.online / stream.offline). */
    submit: (event: NeutralEvent) => guarded(event.type, event.broadcasterId, () => intake.submit(event)),
    close: () => queue.close(),
  };
}

export type LiveWorkflowIntake = NonNullable<ReturnType<typeof createLiveWorkflowIntake>>;
