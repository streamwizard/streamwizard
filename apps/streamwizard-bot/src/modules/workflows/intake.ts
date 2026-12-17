import { mapTwitchEvent, TWITCH_TRIGGER_SUBSCRIPTIONS } from "@repo/workflows/events/twitch";
import { type EventJob, eventJobId } from "@repo/workflows/queues";

/**
 * Hands Twitch events to the workflow engine. Only events some switched-on
 * workflow of that streamer listens to become a job, so a busy chat with no
 * chat workflow costs one cached lookup per message and nothing else.
 */

type WorkflowIntakeDeps = {
  resolveUserId(broadcasterId: string): Promise<string | null>;
  /** Neutral event types the user has a switched-on workflow for (cached by the caller). */
  activeEventTypes(userId: string): Promise<readonly string[]>;
  queue(job: EventJob, jobId: string): Promise<void>;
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
  /** Returns whether a job was queued. Throws on a malformed payload or a failed lookup or queue write. */
  async function handle(n: TwitchNotificationInput): Promise<boolean> {
    if (!TRIGGER_TYPES.has(n.subscriptionType)) return false;
    const userId = await deps.resolveUserId(n.broadcasterId);
    if (!userId) return false;
    const event = mapTwitchEvent(n);
    if (!event) return false;
    if (!(await deps.activeEventTypes(userId)).includes(event.type)) return false;
    await deps.queue({ event, userId, chainDepth: 0, test: false }, eventJobId(event));
    return true;
  }
  return { handle };
}

export type WorkflowIntake = ReturnType<typeof createWorkflowIntake>;
