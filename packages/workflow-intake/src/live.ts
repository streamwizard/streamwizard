import { reportError } from "@repo/sentry";
import { createReportThrottle, errorFingerprint } from "@repo/sentry/throttle";
import { reportBroadcasterError } from "@repo/supabase/queries/users/broadcaster-error";
import { resolveBroadcasterUserId } from "@repo/supabase/queries/users/broadcaster-user";
import { listActiveWorkflowEventTypes } from "@repo/supabase/queries/workflows/triggers";
import { DISCORD_ANSWER_TTL_SECONDS, type DiscordAnswerTo, discordAnswerKey, firstAnswerKey } from "@repo/workflows/command-answer";
import type { NeutralEvent } from "@repo/workflows/events/types";
import { EVENT_JOB_OPTIONS, QUEUES } from "@repo/workflows/queues";
import { SENT_CHAT_TTL_SECONDS } from "@repo/workflows/sent-chat";
import { timerChatKey } from "@repo/workflows/timer-chat";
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

/** SET NX in one go, which BullMQ's own `set` can't do. */
const TAKE_FIRST_ANSWER = { numberOfKeys: 1, lua: `return redis.call("SET", KEYS[1], "bot", "EX", ARGV[1], "NX") and 1 or 0` };

/** Only adds to a counter the engine opened (@repo/workflows, timer-chat.ts), and leaves how long it stays. */
const ADD_TIMER_CHAT = { numberOfKeys: 1, lua: `return redis.call("EXISTS", KEYS[1]) == 1 and redis.call("INCRBY", KEYS[1], ARGV[1]) or 0` };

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

  async function guarded(kind: string, who: Streamer, work: () => Promise<boolean>): Promise<boolean> {
    try {
      return await work();
    } catch (error) {
      report(kind, error, who);
      return false;
    }
  }

  // BullMQ keeps what is added before it was ever connected, without a limit.
  // Once it was, it refuses at once while Redis is away.
  let connected = false;
  queue.waitUntilReady().then(
    () => (connected = true),
    // Closed before it got there. handIn() reports it when there is something to hand in.
    () => undefined,
  );

  return {
    /** An EventSub notification (the bot). */
    send: async (n: TwitchNotificationInput): Promise<void> =>
      void (await guarded(n.subscriptionType, { broadcasterId: n.broadcasterId }, () => intake.handleTwitch(n))),
    /** A neutral event built by the caller for the channel of this user (rest-api's stream.online / stream.offline). */
    submit: async (userId: string, event: NeutralEvent): Promise<void> => void (await guarded(event.type, { userId }, () => intake.submit(userId, event))),
    /**
     * The same for a caller that keeps the live workflows itself (discord-bot),
     * so one that was just switched on doesn't wait for the cache here. False
     * when the queue didn't take it: then nothing starts. `answerTo`: where the
     * workflow can answer a slash command, kept for as long as Discord takes one.
     */
    handIn: (userId: string, event: NeutralEvent, answerTo?: DiscordAnswerTo): Promise<boolean> =>
      guarded(event.type, { userId }, async () => {
        if (!connected) throw new Error("The workflow engine's Redis can't be reached");
        if (answerTo) {
          const redis = await queue.getBackend().client;
          await redis.set(discordAnswerKey(event.id), JSON.stringify(answerTo), { EX: DISCORD_ANSWER_TTL_SECONDS });
        }
        await intake.queueKnown(userId, event);
        return true;
      }),
    /** For the Discord bot, when a workflow takes long to answer: true when it hasn't yet. From then on its answer is a new message. */
    takeFirstAnswer: (userId: string, eventId: string): Promise<boolean> =>
      guarded("command_answer", { userId }, async () => {
        const redis = await queue.getBackend().client;
        redis.defineCommand("takeFirstAnswer", TAKE_FIRST_ANSWER);
        return (await redis.runCommand("takeFirstAnswer", [firstAnswerKey(eventId), DISCORD_ANSWER_TTL_SECONDS])) === 1;
      }),
    /** Messages that came by in each channel's chat, for the timers that wait for chat. Lost while Redis is away: they only wait a bit longer. */
    countTimerChat: async (messages: ReadonlyMap<string, number>): Promise<void> => {
      if (!connected || messages.size === 0) return;
      try {
        const redis = await queue.getBackend().client;
        redis.defineCommand("addTimerChat", ADD_TIMER_CHAT);
        await Promise.all([...messages].map(([broadcasterId, count]) => redis.runCommand("addTimerChat", [timerChatKey(broadcasterId), count])));
      } catch (error) {
        report("timer_chat", error);
      }
    },
    close: () => queue.close(),
  };
}

export type LiveWorkflowIntake = NonNullable<ReturnType<typeof createLiveWorkflowIntake>>;
