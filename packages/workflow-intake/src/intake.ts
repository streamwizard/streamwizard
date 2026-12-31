import type { NeutralEvent } from "@repo/workflows/events/types";
import { mapTwitchEvent, TWITCH_TRIGGER_SUBSCRIPTIONS } from "@repo/workflows/events/twitch";
import { type EventJob, eventJobId } from "@repo/workflows/queues";
import { sentChatKey } from "@repo/workflows/sent-chat";

/**
 * Hands events to the workflow engine. Only events some switched-on workflow
 * of that streamer listens to, or one of their runs waits for, become a job, so a busy chat with no chat
 * workflow costs one cached lookup per message and nothing else.
 *
 * The bot hands in raw EventSub notifications (`handleTwitch`); rest-api,
 * which gets stream.online / stream.offline and has looked up the owner by
 * then, hands in neutral events (`submit`).
 */

export type WorkflowIntakeDeps = {
  resolveUserId(broadcasterId: string): Promise<string | null>;
  /** Neutral event types the user has a switched-on workflow or a waiting run for (cached by the caller). */
  activeEventTypes(userId: string): Promise<readonly string[]>;
  queue(job: EventJob, jobId: string): Promise<void>;
  /** Our bot's Twitch account. */
  botUserId?: string;
  /** Keeps the id of a message one of our accounts sent, for `sentChatKey`'s reader. Not waited for. */
  rememberSentChat?(key: string, messageId: string): void;
};

export type TwitchNotificationInput = {
  subscriptionType: string;
  messageId: string;
  timestamp: string;
  broadcasterId: string;
  event: unknown;
};

const TRIGGER_TYPES: ReadonlySet<string> = new Set(TWITCH_TRIGGER_SUBSCRIPTIONS);

export function createWorkflowIntake(deps: WorkflowIntakeDeps) {
  /** Queues an event the caller knows a workflow listens to, or a run may wait for. Nothing is looked up. */
  const queueKnown = (userId: string, event: NeutralEvent): Promise<void> =>
    deps.queue({ event, userId, chainDepth: 0, test: false }, eventJobId(event));

  /** Queues an event for the owner of its channel. Returns whether a job was queued. */
  async function queueFor(userId: string, event: NeutralEvent): Promise<boolean> {
    if (!(await deps.activeEventTypes(userId)).includes(event.type)) return false;
    await queueKnown(userId, event);
    return true;
  }

  /** What the bot or the streamer says in this channel, so the engine can see that a message it sent did arrive. */
  function rememberOwnChat(event: NeutralEvent, raw: unknown): void {
    if (event.type !== "stream.chat_message" || !deps.rememberSentChat) return;
    const { user, messageId, sourceBroadcasterId } = event.data;
    if (user.id !== deps.botUserId && user.id !== event.broadcasterId) return;
    // Shared chat: said in the other channel.
    if (sourceBroadcasterId && sourceBroadcasterId !== event.broadcasterId) return;
    // As it was sent: a reply or /me typed by hand isn't one of our messages. The mapper checked its shape.
    const { text } = (raw as { message: { text: string } }).message;
    deps.rememberSentChat(sentChatKey(event.broadcasterId, user.id, text), messageId);
  }

  /**
   * Queues an EventSub notification for the channel that received it (in a
   * shared chat, the channel whose subscription it is). Returns whether a job
   * was queued. Throws on a malformed payload or a failed lookup or queue write.
   */
  async function handleTwitch(n: TwitchNotificationInput): Promise<boolean> {
    if (!TRIGGER_TYPES.has(n.subscriptionType)) return false;
    const userId = await deps.resolveUserId(n.broadcasterId);
    if (!userId) return false;
    const event = mapTwitchEvent(n);
    if (!event) return false;
    rememberOwnChat(event, n.event);
    return queueFor(userId, event);
  }

  return { handleTwitch, submit: queueFor, queueKnown };
}

export type WorkflowIntake = ReturnType<typeof createWorkflowIntake>;
