import type { Cooldown } from "@repo/workflows/audience/schema";
import type { NeutralEvent } from "@repo/workflows/events/types";
import { DISCORD_ANSWER_TTL_SECONDS, DiscordAnswerSchema, type DiscordAnswerTo, discordAnswerKey, firstAnswerKey } from "@repo/workflows/command-answer";
import { sentChatKey } from "@repo/workflows/sent-chat";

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
  del(key: string): Promise<unknown>;
};

/** How long we remember a message we sent, to ignore it as a trigger. */
const SENT_MESSAGE_TTL_SECONDS = 5 * 60;
/** How long we remember that a step sent something. As long as its result (runs/step-results): a job that this engine left behind may be picked up hours later. */
const LOST_ANSWER_TTL_SECONDS = 24 * 60 * 60;
/** How long we remember that a run was counted. Longer than an event job's retries take. */
const COUNTED_RUN_TTL_SECONDS = 10 * 60;
/**
 * A chat message within this many seconds of our own answer to the same
 * chatter counts one level deeper in a chain (another bot answering us). Per
 * chatter, so a crowd typing a command isn't mistaken for a loop.
 */
const CHAIN_WINDOW_SECONDS = 5;

/**
 * A streamer has four budgets of runs per minute, each as large as the
 * plan's `max_runs_per_minute`: one for what people type in chat, one for
 * what they do in the streamer's Discord server, one for the buttons the
 * streamer presses on their phone, and one for everything else
 * (raids, subs, redemptions, schedules, the camera). A busy chat reaches its
 * cap in seconds, and that must not cost the streamer their raid; a train of
 * subs, or a server full of people pressing one button, must not switch off
 * the chat commands either.
 */
export type RunBudget = "chat" | "discord" | "buttons" | "events";

export function runBudget(event: NeutralEvent): RunBudget {
  if (event.type === "command.used") return event.data.platform === "discord" ? "discord" : "chat";
  if (event.type === "button.pressed") return "buttons";
  if (event.type.startsWith("discord.")) return "discord";
  // A message AutoMod holds was typed in chat too.
  return event.type === "stream.chat_message" || event.type === "stream.automod_hold" ? "chat" : "events";
}

export function createRateLimits(store: CounterStore, now: () => number = Date.now) {
  /** SET NX with a TTL: true when this call took the slot. */
  async function claim(key: string, seconds: number, value = "1"): Promise<boolean> {
    return (await store.set(key, value, "EX", String(seconds), "NX")) !== null;
  }

  return {
    /**
     * Counts one run for a streamer in the current minute, in its own budget.
     * True while that budget's count is within `maxPerMinute`. A run let
     * through before (a retry of the event that starts it) isn't counted again.
     */
    async allowRun(userId: string, budget: RunBudget, maxPerMinute: number, runId: string): Promise<boolean> {
      const counted = `wf:counted:${runId}`;
      if (await store.exists(counted)) return true;
      const minute = Math.floor(now() / 60_000);
      const key = `wf:runs:${userId}:${budget}:${minute}`;
      const count = await store.incr(key);
      if (count === 1) await store.expire(key, 120);
      if (count > maxPerMinute) return false;
      await store.set(counted, "1", "EX", String(COUNTED_RUN_TTL_SECONDS));
      return true;
    },

    /**
     * Called after our own chat send: the message can't start a workflow
     * (loop guard), and chat in this channel for the next few seconds counts
     * one level deeper than the run that sent it. `chatterId`: who started that
     * run (null when no chatter did, like a raid). `step`: the idempotency key
     * of the step that sent it.
     */
    async rememberSentMessage(messageId: string, broadcasterId: string, chainDepth: number, chatterId: string | null, step: string): Promise<void> {
      await store.set(`wf:sent:${messageId}`, step, "EX", String(SENT_MESSAGE_TTL_SECONDS));
      if (chatterId) await store.set(`wf:lastsend:${broadcasterId}:${chatterId}`, String(chainDepth), "EX", String(CHAIN_WINDOW_SECONDS));
    },

    /**
     * A history line for a run that never started (rate limit, loop guard, a
     * revision the engine refused): true for the first one per workflow and
     * reason each minute, so busy chat doesn't fill the history with them.
     */
    async claimSkipLine(workflowId: string, reason: string): Promise<boolean> {
      const minute = Math.floor(now() / 60_000);
      return claim(`wf:skipline:${workflowId}:${reason}:${minute}`, 60);
    },

    async isOwnMessage(messageId: string): Promise<boolean> {
      return store.exists(`wf:sent:${messageId}`);
    },

    /**
     * The message this step sent before it could say so: the bot saw one with
     * this text come by (sent-chat), and it isn't one we know from another
     * step. Null when it isn't in chat.
     */
    async findSentChat(broadcasterId: string, senderId: string, text: string, step: string): Promise<string | null> {
      const messageId = await store.get(sentChatKey(broadcasterId, senderId, text));
      if (messageId === null) return null;
      const sentBy = await store.get(`wf:sent:${messageId}`);
      return sentBy === null || sentBy === step ? messageId : null;
    },

    /** Where a slash command is answered, as the Discord bot kept it. */
    async findDiscordAnswer(eventId: string): Promise<DiscordAnswerTo | null> {
      const kept = await store.get(discordAnswerKey(eventId));
      return kept === null ? null : DiscordAnswerSchema.parse(JSON.parse(kept));
    },

    /** Whether this step gives the first answer to a command: the same step passes again on a retry. The Discord bot takes it when that lasts too long. */
    async isFirstAnswer(eventId: string, step: string): Promise<boolean> {
      const key = firstAnswerKey(eventId);
      return (await claim(key, DISCORD_ANSWER_TTL_SECONDS, step)) || (await store.get(key)) === step;
    },

    lostAnswers: {
      async get(key: string): Promise<number | null> {
        const sentAt = await store.get(`wf:lost:${key}`);
        return sentAt === null ? null : Number(sentAt);
      },
      async save(key: string, sentAt: number): Promise<void> {
        await store.set(`wf:lost:${key}`, String(sentAt), "EX", String(LOST_ANSWER_TTL_SECONDS));
      },
      async forget(key: string): Promise<void> {
        await store.del(`wf:lost:${key}`);
      },
    },

    /** Chain depth for a chat message from `chatterId` arriving now: one deeper than our last answer to them, if it was recent. */
    async chainDepthFor(broadcasterId: string, chatterId: string, depth: number): Promise<number> {
      const last = await store.get(`wf:lastsend:${broadcasterId}:${chatterId}`);
      const lastDepth = last === null ? Number.NaN : Number(last);
      return Number.isInteger(lastDepth) ? Math.max(depth, lastDepth + 1) : depth;
    },

    /**
     * A trigger's cooldown: true when the run may start, and starts the
     * cooldown. The global window is claimed first; a person still on their
     * own cooldown doesn't use up the global one. The cooldown remembers which
     * event started it (`eventId`), so a retry of that event passes again.
     */
    async passCooldown(ofWhat: string, chatterId: string | null, cooldown: Cooldown, eventId: string): Promise<boolean> {
      const globalKey = `wf:cd:${ofWhat}:g`;
      const userKey = chatterId && cooldown.userSeconds > 0 ? `wf:cd:${ofWhat}:u:${chatterId}` : null;
      if (userKey) {
        const startedBy = await store.get(userKey);
        if (startedBy !== null && startedBy !== eventId) return false;
      }
      if (cooldown.globalSeconds > 0 && !(await claim(globalKey, cooldown.globalSeconds, eventId)) && (await store.get(globalKey)) !== eventId) {
        return false;
      }
      if (userKey) await claim(userKey, cooldown.userSeconds, eventId);
      return true;
    },
  };
}

export type RateLimits = ReturnType<typeof createRateLimits>;
