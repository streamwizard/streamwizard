import type { BuiltinAction } from "@repo/commands/builtins";
import { QUEUE_CHANGED } from "@repo/commands/messages";
import { QUEUE_LIMITS } from "@repo/schemas/viewer-queue";
import { reportError } from "@repo/sentry";
import { createReportThrottle, errorFingerprint } from "@repo/sentry/throttle";
import { supabase } from "@repo/supabase";
import { getViewerQueue, joinQueue, leaveQueue, listPlayers, listWaiting } from "@repo/supabase/queries/commands/viewer-queue";
import type { TwitchApi } from "@repo/twitch-api";
import { cutText } from "@repo/workflows/lib/text";
import { overlayWsClient } from "@/overlay-ws-client";
import { groupAnswer, queueAnswer, type QueueUse } from "./answers";

/*
 * !join, !leave and !queue. The bot does these itself: a whole chat can join
 * in a few seconds. Everybody is saved at once, and together they get one
 * answer.
 */

/** How long the bot collects before it answers. */
const COLLECT_MS = 5_000;
/** The Queue tab reads everything again for each push, so a rush is one push. */
const PUSH_MS = 1_000;

type Chat = Pick<TwitchApi, "chat">;

/** Somebody who used one of the commands. */
export type QueueUser = { userId: string; broadcasterId: string; viewer: { id: string; name: string }; isSubscriber: boolean; text: string; messageId: string; twitchApi: Chat };

const mayReport = createReportThrottle({ intervalMs: 10 * 60_000 });

export function createQueueDesk({ collectMs = COLLECT_MS, pushMs = PUSH_MS, push }: { collectMs?: number; pushMs?: number; push(userId: string): void }) {
  /** Per channel, what the next answer is about. */
  const collected = new Map<string, { uses: QueueUse[]; answer(): Promise<void>; timer: ReturnType<typeof setTimeout> }>();
  const pushes = new Map<string, ReturnType<typeof setTimeout>>();

  function changed(userId: string): void {
    if (pushes.has(userId)) return;
    pushes.set(
      userId,
      setTimeout(() => {
        pushes.delete(userId);
        push(userId);
      }, pushMs),
    );
  }

  async function answer(userId: string, broadcasterId: string, twitchApi: Chat, join: string): Promise<void> {
    const { uses } = collected.get(broadcasterId) ?? { uses: [] };
    collected.delete(broadcasterId);
    try {
      const message = groupAnswer(uses, (await listWaiting(supabase, userId)).length, join);
      if (message !== "") await twitchApi.chat.sendMessage({ message });
    } catch (error) {
      if (mayReport(errorFingerprint(error))) reportError(error, "queue.answer", { broadcasterId });
    }
  }

  function collect({ userId, broadcasterId, twitchApi }: QueueUser, use: QueueUse, join: string): void {
    const waiting = collected.get(broadcasterId);
    if (waiting) {
      waiting.uses.push(use);
      return;
    }
    const say = () => answer(userId, broadcasterId, twitchApi, join);
    collected.set(broadcasterId, { uses: [use], answer: say, timer: setTimeout(() => void say(), collectMs) });
  }

  return {
    /** `join`: what people type to get in, "!join". Throws when the database doesn't answer. */
    async use(action: BuiltinAction, user: QueueUser, join: string): Promise<void> {
      const { userId, viewer, isSubscriber, text, messageId, twitchApi } = user;
      if (action === "queue.join") {
        const gameName = cutText(text.replace(/\s+/g, " ").trim(), QUEUE_LIMITS.gameName) || null;
        const result = await joinQueue(supabase, userId, { twitchUserId: viewer.id, name: viewer.name, gameName, isSubscriber });
        collect(user, { name: viewer.name, did: "join", result }, join);
        if (result.outcome === "joined" || result.outcome === "already") changed(userId);
      } else if (action === "queue.leave") {
        if (!(await leaveQueue(supabase, userId, { twitchUserId: viewer.id }))) return;
        collect(user, { name: viewer.name, did: "leave" }, join);
        changed(userId);
      } else {
        const queue = await getViewerQueue(supabase, userId);
        const [waiting, playing] = await Promise.all([listWaiting(supabase, userId), listPlayers(supabase, userId, queue.round)]);
        const message = queueAnswer({ isOpen: queue.is_open, perGame: queue.players_per_game, waiting, playing, askerId: viewer.id, join });
        await twitchApi.chat.sendMessage({ message, replyToMessageId: messageId });
      }
    },
    /** Says and sends what is still collected, before the process stops. */
    async flush(): Promise<void> {
      for (const [userId, timer] of pushes) {
        clearTimeout(timer);
        push(userId);
      }
      pushes.clear();
      const open = [...collected.values()];
      for (const { timer } of open) clearTimeout(timer);
      await Promise.all(open.map(({ answer: say }) => say()));
    },
  };
}

export const queueDesk = createQueueDesk({ push: (userId) => overlayWsClient.send({ userId, type: QUEUE_CHANGED, payload: {} }) });
