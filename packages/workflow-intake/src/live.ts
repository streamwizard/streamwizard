import { reportError } from "@repo/sentry";
import { createReportThrottle, errorFingerprint } from "@repo/sentry/throttle";
import { reportBroadcasterError } from "@repo/supabase/queries/users/broadcaster-error";
import { resolveBroadcasterUserId } from "@repo/supabase/queries/users/broadcaster-user";
import { listActiveWorkflowEventTypes } from "@repo/supabase/queries/workflows/triggers";
import type { NeutralEvent } from "@repo/workflows/events/types";
import { EVENT_JOB_OPTIONS, QUEUES } from "@repo/workflows/queues";
import { SENT_CHAT_TTL_SECONDS } from "@repo/workflows/sent-chat";
import { Queue } from "bullmq";
import { createKnownEventTypes } from "./event-types";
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
  /** Service-role client, to read whose channel an event is for and which event types have workflows or waiting runs. */
  client: Parameters<typeof listActiveWorkflowEventTypes>[0];
  /** Our bot's Twitch account, for a service that gets chat: its messages are remembered, so a lost answer can be checked. */
  botUserId?: string;
  /** Tag for Sentry and logs: "bot", "rest-api". */
  source: string;
};

/** Whose event failed. A report names them by user id, so a Twitch id is looked up first. */
type Streamer = { userId: string } | { broadcasterId: string };

export function createLiveWorkflowIntake(options: LiveWorkflowIntakeOptions) {
  if (!options.redisUrl) return null;
  // A broken Redis or a schema change fails on every event: report once an hour per kind.
  const allowReport = createReportThrottle({ intervalMs: 60 * 60_000 });
  const queue = new Queue(QUEUES.events, {
    connection: { url: options.redisUrl, maxRetriesPerRequest: 3, enableOfflineQueue: false },
    defaultJobOptions: EVENT_JOB_OPTIONS,
  });
  const intake = createWorkflowIntake({
    resolveUserId: (broadcasterId) => resolveBroadcasterUserId(options.client, broadcasterId),
    activeEventTypes: createKnownEventTypes((userId) => listActiveWorkflowEventTypes(options.client, userId)),
    queue: async (job, jobId) => {
      await queue.add("event", job, { jobId });
    },
    botUserId: options.botUserId,
    rememberSentChat: (key, messageId) => {
      void queue
        .getBackend()
        .client.then((redis) => redis.set(key, messageId, { EX: SENT_CHAT_TTL_SECONDS }))
        .catch((error: unknown) => report("sent_chat", error));
    },
  });

  function report(kind: string, error: unknown, who?: Streamer): void {
    if (!allowReport(`${kind} ${errorFingerprint(error)}`)) return;
    const context = { source: options.source, type: kind };
    if (who && "broadcasterId" in who) reportBroadcasterError(options.client, error, "workflows.intake", who.broadcasterId, context);
    else reportError(error, "workflows.intake", { ...context, ...who });
  }

  async function guarded(kind: string, who: Streamer, work: () => Promise<boolean>): Promise<void> {
    try {
      await work();
    } catch (error) {
      report(kind, error, who);
    }
  }

  return {
    /** An EventSub notification (the bot). */
    send: (n: TwitchNotificationInput) =>
      guarded(n.subscriptionType, { broadcasterId: n.broadcasterId }, () => intake.handleTwitch(n)),
    /** A neutral event built by the caller for the channel of this user (rest-api's stream.online / stream.offline). */
    submit: (userId: string, event: NeutralEvent) => guarded(event.type, { userId }, () => intake.submit(userId, event)),
    close: () => queue.close(),
  };
}

export type LiveWorkflowIntake = NonNullable<ReturnType<typeof createLiveWorkflowIntake>>;
