import type { Cooldown } from "@repo/workflows/audience/schema";

/**
 * Small Redis counters and markers. BullMQ's per-group limits are a paid
 * feature, so per-streamer caps, cooldowns and the loop guard are kept here.
 */

/** The few Redis commands we use; Bun's RedisClient fits, tests pass a fake. */
export type CounterStore = {
  incr(key: string): Promise<number>;
  expire(key: string, seconds: number): Promise<unknown>;
  /** SET with options as strings: "EX", "30", "NX". Resolves null when NX found the key. */
  set(key: string, value: string, ...options: string[]): Promise<unknown>;
  get(key: string): Promise<string | null>;
  exists(key: string): Promise<boolean>;
};

/** How long we remember a message we sent, to ignore it as a trigger. */
const SENT_MESSAGE_TTL_SECONDS = 5 * 60;
/**
 * A chat message within this many seconds of our own send in the same
 * channel counts one level deeper in a chain (another bot answering us).
 */
const CHAIN_WINDOW_SECONDS = 5;

export function createRateLimits(store: CounterStore, now: () => number = Date.now) {
  /** SET NX with a TTL: true when this call took the slot. */
  async function claim(key: string, seconds: number): Promise<boolean> {
    return (await store.set(key, "1", "EX", String(seconds), "NX")) !== null;
  }

  return {
    /**
     * Counts one run for a streamer in the current minute. True while the
     * count is within `maxPerMinute`.
     */
    async allowRun(userId: string, maxPerMinute: number): Promise<boolean> {
      const minute = Math.floor(now() / 60_000);
      const key = `wf:runs:${userId}:${minute}`;
      const count = await store.incr(key);
      if (count === 1) await store.expire(key, 120);
      return count <= maxPerMinute;
    },

    /**
     * Called after our own chat send: the message can't start a workflow
     * (loop guard), and chat in this channel for the next few seconds counts
     * one level deeper than the run that sent it.
     */
    async rememberSentMessage(messageId: string, broadcasterId: string, chainDepth: number): Promise<void> {
      await store.set(`wf:sent:${messageId}`, "1", "EX", String(SENT_MESSAGE_TTL_SECONDS));
      await store.set(`wf:lastsend:${broadcasterId}`, String(chainDepth), "EX", String(CHAIN_WINDOW_SECONDS));
    },

    async isOwnMessage(messageId: string): Promise<boolean> {
      return store.exists(`wf:sent:${messageId}`);
    },

    /** Chain depth for a chat message arriving now: one deeper than our last send here, if it was recent. */
    async chainDepthFor(broadcasterId: string, depth: number): Promise<number> {
      const last = await store.get(`wf:lastsend:${broadcasterId}`);
      const lastDepth = last === null ? Number.NaN : Number(last);
      return Number.isInteger(lastDepth) ? Math.max(depth, lastDepth + 1) : depth;
    },

    /**
     * A trigger's cooldown: true when the run may start, and starts the
     * cooldown. The global window is claimed first; a person still on their
     * own cooldown doesn't use up the global one.
     */
    async passCooldown(workflowId: string, chatterId: string | null, cooldown: Cooldown): Promise<boolean> {
      if (chatterId && cooldown.userSeconds > 0 && (await store.exists(`wf:cd:${workflowId}:u:${chatterId}`))) return false;
      if (cooldown.globalSeconds > 0 && !(await claim(`wf:cd:${workflowId}:g`, cooldown.globalSeconds))) return false;
      if (chatterId && cooldown.userSeconds > 0) await claim(`wf:cd:${workflowId}:u:${chatterId}`, cooldown.userSeconds);
      return true;
    },
  };
}

export type RateLimits = ReturnType<typeof createRateLimits>;
