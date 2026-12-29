import { countsFrom, dueAt } from "@repo/commands/timers";
import type { RunningTimer } from "@repo/supabase/queries/commands/chat-timers";
import { TIMER_CHAT_TTL_SECONDS, timerChatKey } from "@repo/workflows/timer-chat";
import type { CounterStore } from "@/modules/limits/rate";
import type { TimerTurn } from "./post";

/**
 * The timers' clock: once a minute (a maintenance job, so one replica runs
 * it) every live channel's timers are looked at, and at most one gets its
 * turn. A timer waits until its minutes are over and chat had enough messages
 * since its last one; it never catches up on a turn it missed. Nothing here is
 * final: the message itself claims the turn (post.ts), so a tick that runs
 * twice is harmless.
 */

const MINUTE_MS = 60_000;
/** Between two messages of a channel, whatever timers they are from. */
const CHANNEL_GAP_MS = 2 * MINUTE_MS;
/** Longer than a timer can wait: the most minutes it can have, and chat that is quiet for days. */
const SINCE_TTL_SECONDS = 7 * 24 * 3600;

export type TimerTickDeps = {
  running(): Promise<RunningTimer[]>;
  store: Pick<CounterStore, "get" | "set" | "expire">;
  /** For the Timers tab: how many chat messages it still waits for, null when it doesn't. */
  waitsFor(timerId: string, messages: number | null): Promise<void>;
  queue(turn: TimerTurn): Promise<void>;
};

/** Keeps the bot counting this channel's chat, and gives the count so far. */
async function chatCount(store: TimerTickDeps["store"], broadcasterId: string): Promise<number> {
  const key = timerChatKey(broadcasterId);
  await store.set(key, "0", "EX", String(TIMER_CHAT_TTL_SECONDS), "NX");
  await store.expire(key, TIMER_CHAT_TTL_SECONDS);
  return Number(await store.get(key)) || 0;
}

/** How many messages chat had since `from`, when the timer's minutes started. The count at that moment is kept per timer. */
async function chatSince(store: TimerTickDeps["store"], timerId: string, from: number, count: number): Promise<number> {
  const key = `timers:since:${timerId}`;
  const [keptFrom, keptCount = 0] = ((await store.get(key)) ?? "").split("|").map(Number);
  const isKept = keptFrom === from;
  if (isKept && count >= keptCount) return count - keptCount;
  // Its minutes just started. Or the counter did, and then all of it came after.
  const start = isKept ? 0 : count;
  await store.set(key, `${from}|${start}`, "EX", String(SINCE_TTL_SECONDS));
  return count - start;
}

async function tickChannel(deps: TimerTickDeps, timers: readonly RunningTimer[], now: number): Promise<void> {
  const broadcasterId = timers[0]!.broadcaster_id;
  const count = timers.some((timer) => timer.min_chat_messages > 0) ? await chatCount(deps.store, broadcasterId) : 0;
  const ready: { timer: RunningTimer; due: number }[] = [];
  for (const timer of timers) {
    const startedAt = timer.stream_started_at === null ? null : new Date(timer.stream_started_at);
    const due = dueAt(timer, startedAt);
    const said = timer.min_chat_messages > 0 ? await chatSince(deps.store, timer.id, countsFrom(timer, startedAt), count) : 0;
    const missing = due <= now && said < timer.min_chat_messages ? timer.min_chat_messages - said : null;
    if (missing !== timer.messages_missing) await deps.waitsFor(timer.id, missing);
    if (due <= now && missing === null) ready.push({ timer, due });
  }
  const lastPost = Math.max(...timers.map((timer) => (timer.last_posted_at === null ? 0 : Date.parse(timer.last_posted_at))));
  if (ready.length === 0 || now - lastPost < CHANNEL_GAP_MS) return;
  const { timer } = ready.reduce((first, other) => (other.due < first.due ? other : first));
  await deps.queue({ timerId: timer.id, userId: timer.user_id, broadcasterId, posts: timer.posts, at: new Date(now).toISOString() });
}

export async function runTimerTick(deps: TimerTickDeps, at: number = Date.now()): Promise<void> {
  // The whole minute, so the seconds a tick starts late don't add up.
  const now = Math.floor(at / MINUTE_MS) * MINUTE_MS;
  const channels = new Map<string, RunningTimer[]>();
  for (const timer of await deps.running()) channels.set(timer.broadcaster_id, [...(channels.get(timer.broadcaster_id) ?? []), timer]);
  for (const timers of channels.values()) await tickChannel(deps, timers, now);
}
