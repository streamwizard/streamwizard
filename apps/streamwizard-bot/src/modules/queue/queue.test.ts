import { beforeEach, expect, mock, test } from "bun:test";
import type { JoinedQueue } from "@repo/supabase/queries/commands/viewer-queue";

let joined: Record<string, unknown>[] = [];
let outcome: JoinedQueue["outcome"] = "joined";
let isAway = false;
const reported: string[] = [];

mock.module("@repo/supabase", () => ({ supabase: {} }));
mock.module("@repo/sentry", () => ({ reportError: (_error: unknown, context: string) => void reported.push(context) }));
mock.module("@/overlay-ws-client", () => ({ overlayWsClient: { send: () => {} } }));
mock.module("@repo/supabase/queries/commands/viewer-queue", () => ({
  joinQueue: async (_client: unknown, _user: string, viewer: Record<string, unknown>) => (joined.push(viewer), { outcome, place: joined.length }),
  leaveQueue: async (_client: unknown, _user: string, { twitchUserId }: { twitchUserId: string }) => twitchUserId === "Anna",
  listWaiting: async () => {
    if (isAway) throw new Error("database away");
    return joined.map((viewer, index) => ({ twitch_user_id: viewer.twitchUserId, name: viewer.name, place: index + 1 }));
  },
  listPlayers: async () => [],
  getViewerQueue: async () => ({ is_open: true, players_per_game: 4, round: 0 }),
}));
const { createQueueDesk } = await import("./queue");

let said: object[] = [];
let pushed: string[] = [];
const twitchApi = { chat: { sendMessage: async (message: object) => (said.push(message), { data: [] }) } } as never;
const desk = createQueueDesk({ collectMs: 60_000, pushMs: 60_000, push: (userId) => void pushed.push(userId) });
const use = (name: string, action: Parameters<typeof desk.use>[0] = "queue.join", text = "", channel = "1") =>
  desk.use(action, { userId: `user${channel}`, broadcasterId: channel, viewer: { id: name, name }, isSubscriber: false, text, messageId: "m1", twitchApi }, "!join");

beforeEach(() => {
  [joined, said, pushed, outcome, isAway] = [[], [], [], "joined", false];
  reported.length = 0;
});

test("everybody is saved at once, and they get one answer and the page one push", async () => {
  await Promise.all(["Anna", "Ben", "Chris"].map((name) => use(name)));
  expect(joined).toHaveLength(3);
  expect([said, pushed]).toEqual([[], []]);
  await desk.flush();
  expect(said).toEqual([{ message: "@Anna, @Ben and @Chris are in | 3 people wait" }]);
  expect(pushed).toEqual(["user1"]);
});

test("each channel has an answer of its own", async () => {
  await use("Anna");
  await use("Ben", "queue.join", "", "2");
  await desk.flush();
  expect([said.length, pushed]).toEqual([2, ["user1", "user2"]]);
});

test("what they type is their name in the game, in one line and not too long", async () => {
  for (const text of [" Anna \n Plays ", "", "x".repeat(80)]) await use("Anna", "queue.join", text);
  expect(joined.map(({ gameName }) => gameName)).toEqual(["Anna Plays", null, "x".repeat(50)]);
  await desk.flush();
});

test("nothing changed is no push, and leaving a queue you're not in no answer", async () => {
  outcome = "closed";
  await use("Ben");
  await use("Ben", "queue.leave");
  await desk.flush();
  expect([said, pushed]).toEqual([[{ message: "The queue is closed" }], []]);
  await use("Anna", "queue.leave");
  await desk.flush();
  expect([said[1], pushed]).toEqual([{ message: "@Anna left the queue" }, ["user1"]]);
});

test("!queue is answered right away, as a reply", async () => {
  await use("Zoe", "queue.show");
  expect(said).toEqual([{ message: "Nobody waits | Type !join to play along", replyToMessageId: "m1" }]);
});

test("a database that is away is reported, and the next answer comes again", async () => {
  await use("Anna");
  isAway = true;
  await desk.flush();
  expect([said, reported]).toEqual([[], ["queue.answer"]]);
  isAway = false;
  await use("Ben");
  await desk.flush();
  expect(said).toEqual([{ message: "@Ben is in, number 2" }]);
});
