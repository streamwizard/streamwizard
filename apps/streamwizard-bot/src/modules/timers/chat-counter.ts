import { STREAMWIZARD_BOT_USER_ID } from "@repo/twitch-api";
import { createSeenMessages } from "@/lib/seen-messages";
import { workflowIntake } from "@/modules/workflows/live";

/*
 * Counts the messages in every chat, for timers that wait until chat is
 * active. Added up here and handed over every few seconds: a busy chat has far
 * too many for a write each. Only how many there were, never what or who.
 */

const EVERY_MS = 10_000;

export function createChatCounter(hand: (messages: ReadonlyMap<string, number>) => Promise<void>) {
  let messages = new Map<string, number>();
  const seen = createSeenMessages();

  async function flush(): Promise<void> {
    if (messages.size === 0) return;
    const counted = messages;
    messages = new Map();
    await hand(counted);
  }

  return {
    /** Our own bot doesn't make a chat active: its timers would keep each other going. */
    count(broadcasterId: string, chatterId: string, messageId: string): void {
      if (chatterId === STREAMWIZARD_BOT_USER_ID || !seen.isFirst(`${broadcasterId}:${messageId}`)) return;
      messages.set(broadcasterId, (messages.get(broadcasterId) ?? 0) + 1);
    },
    flush,
    /** unref'd: it must never be what keeps the process alive. */
    start: () => void setInterval(() => void flush(), EVERY_MS).unref?.(),
  };
}

export const timerChat = createChatCounter(async (messages) => workflowIntake?.countTimerChat(messages));
