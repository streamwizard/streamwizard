import { describe, expect, test } from "bun:test";
import type { RunningTimer } from "@repo/supabase/queries/commands/chat-timers";
import { timerChatKey } from "@repo/workflows/timer-chat";
import { memoryStore } from "@/modules/limits/test-kit";
import type { TimerTurn } from "./post";
import { runTimerTick } from "./tick";

const at = (time: string) => `2026-12-29T${time}Z`;

/** Live since 20:00 and switched on long before, every 15 minutes, whatever chat does. */
const timer = (id: string, change: Partial<RunningTimer> = {}): RunningTimer => ({
  id,
  user_id: "u1",
  broadcaster_id: "12345",
  stream_started_at: at("20:00:00"),
  every_minutes: 15,
  min_chat_messages: 0,
  enabled_at: "2026-12-01T10:00:00Z",
  last_posted_at: null,
  posts: 0,
  messages_missing: null,
  ...change,
});

/** The engine with a clock of its own. A turn is taken at once, like the message does. */
function engine(...timers: RunningTimer[]) {
  const store = memoryStore();
  const said: string[] = [];
  const turns: TimerTurn[] = [];
  let isTaken = true;
  const deps = {
    store,
    running: async () => timers.map((one) => ({ ...one })),
    waitsFor: async (id: string, messages: number | null) => void (timers.find((one) => one.id === id)!.messages_missing = messages),
    queue: async (turn: TimerTurn) => {
      turns.push(turn);
      if (!isTaken) return;
      const one = timers.find(({ id }) => id === turn.timerId)!;
      said.push(`${turn.at.slice(11, 16)} ${one.id}`);
      Object.assign(one, { posts: one.posts + 1, last_posted_at: turn.at });
    },
  };
  const chat = async (messages: number, broadcasterId = "12345") => {
    // Like the bot: only to a counter that is there.
    if (await store.exists(timerChatKey(broadcasterId))) for (let i = 0; i < messages; i++) await store.incr(timerChatKey(broadcasterId));
  };
  /** Every minute from `from` up to `to`, a few seconds late, with this many messages in each. */
  const run = async (from: string, to: string, messagesPerMinute = 0) => {
    for (let now = Date.parse(at(`${from}:07`)); now <= Date.parse(at(`${to}:59`)); now += 60_000) {
      await runTimerTick(deps, now);
      await chat(messagesPerMinute);
    }
  };
  return { store, said, turns, chat, run, leaveTurns: () => (isTaken = false) };
}

describe("when a timer says something", () => {
  test("the first time a whole interval after going live, then every interval", async () => {
    const { run, said } = engine(timer("a"));
    await run("20:00", "20:50");
    expect(said).toEqual(["20:15 a", "20:30 a", "20:45 a"]);
  });

  test("one that is switched on during the stream starts its minutes then", async () => {
    const { run, said } = engine(timer("a", { enabled_at: at("20:10:30") }));
    await run("20:10", "20:30");
    expect(said).toEqual(["20:26 a"]);
  });

  test("several take turns, two minutes apart, the one that waited longest first", async () => {
    const { run, said } = engine(timer("a"), timer("b"), timer("c", { every_minutes: 14 }));
    await run("20:00", "20:34");
    expect(said).toEqual(["20:14 c", "20:16 a", "20:18 b", "20:28 c", "20:31 a", "20:33 b"]);
  });

  test("it doesn't catch up after the engine was away", async () => {
    const { run, said } = engine(timer("a"));
    await run("20:00", "20:01");
    await run("21:20", "21:30");
    expect(said).toEqual(["21:20 a"]);
  });

  test("channels don't wait for each other", async () => {
    const { run, said } = engine(timer("a"), timer("b", { broadcaster_id: "67890" }));
    await run("20:00", "20:15");
    expect(said).toEqual(["20:15 a", "20:15 b"]);
  });

  test("a turn that wasn't taken yet is the same turn a minute later", async () => {
    const { run, turns, leaveTurns } = engine(timer("a", { posts: 4 }));
    leaveTurns();
    await run("20:15", "20:16");
    expect(turns.map(({ timerId, posts }) => ({ timerId, posts }))).toEqual([
      { timerId: "a", posts: 4 },
      { timerId: "a", posts: 4 },
    ]);
  });
});

describe("only when chat is active", () => {
  test("waits for enough messages since its last one, and says how many are missing", async () => {
    const quiet = timer("a", { min_chat_messages: 5 });
    const { run, said, chat } = engine(quiet);
    await run("20:00", "20:14");
    expect(quiet.messages_missing).toBeNull();
    await chat(2);
    await run("20:15", "20:20");
    expect({ said, missing: quiet.messages_missing }).toEqual({ said: [], missing: 3 });
    await chat(3);
    await run("20:21", "20:21");
    expect({ said, missing: quiet.messages_missing }).toEqual({ said: ["20:21 a"], missing: null });
    // Those five were for that one.
    await run("20:22", "20:40");
    expect({ count: said.length, missing: quiet.messages_missing }).toEqual({ count: 1, missing: 5 });
  });

  test("one that waits for chat doesn't hold up the others", async () => {
    const { run, said } = engine(timer("a", { min_chat_messages: 5 }), timer("b", { every_minutes: 16 }));
    await run("20:00", "20:17");
    expect(said).toEqual(["20:16 b"]);
  });

  test("counts on when the counter was lost", async () => {
    const { run, said, chat, store } = engine(timer("a", { min_chat_messages: 5 }));
    await run("20:00", "20:05", 10);
    // Switched on again with a count in it, then the counter is gone.
    await run("20:06", "20:06");
    await store.del(timerChatKey("12345"));
    await run("20:07", "20:07");
    await chat(5);
    await run("20:15", "20:15");
    expect(said).toEqual(["20:15 a"]);
  });

  test("only opens a counter for a channel that needs one, and keeps it open", async () => {
    const { run, store } = engine(timer("a"), timer("b", { broadcaster_id: "67890", min_chat_messages: 1 }));
    await run("20:00", "20:01");
    expect(await store.exists(timerChatKey("12345"))).toBe(false);
    expect(store.ttl.get(timerChatKey("67890"))).toBe(300);
  });
});
