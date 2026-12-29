import { afterAll, beforeEach, expect, mock, spyOn, test } from "bun:test";
import { QUEUE_DEFAULTS } from "@repo/schemas/viewer-queue";
import * as tracking from "@/lib/tracking/track";

let signedIn = true;
let taken: object[] = [];
let calls: unknown[] = [];
let told: string[] = [];

const trackSpy = spyOn(tracking, "track").mockResolvedValue(undefined);
afterAll(() => trackSpy.mockRestore());

const realAuth = await import("@/lib/auth");
mock.module("@/lib/auth", () => ({ ...realAuth, tryAuthContext: async () => (signedIn ? { user: { id: "user-1" }, supabase: "theirs", broadcasterId: "1" } : null) }));
const realCache = await import("next/cache");
mock.module("next/cache", () => ({ ...realCache, revalidatePath: () => {} }));
mock.module("@repo/supabase/next/admin", () => ({ supabaseAdmin: "admin" }));
const realWs = await import("@repo/ws-client");
mock.module("@repo/ws-client", () => ({ ...realWs, pushToUser: (type: string) => async (user: string) => void told.push(`${type} ${user}`) }));
const realCommands = await import("@repo/commands/queue");
mock.module("@repo/commands/queue", () => ({ ...realCommands, openViewerQueue: async (client: string, user: string) => (calls.push(["open", client, user]), true) }));
const realQueue = await import("@repo/supabase/queries/commands/viewer-queue");
const called = (name: string, gives: () => unknown) => async (...args: unknown[]) => (calls.push([name, ...args]), gives());
mock.module("@repo/supabase/queries/commands/viewer-queue", () => ({
  ...realQueue,
  setQueueOpen: called("setOpen", () => true),
  takeNext: called("next", () => taken),
  moveToTop: called("top", () => true),
  leaveQueue: called("out", () => true),
  emptyQueue: called("empty", () => 3),
  saveQueueSettings: called("save", () => undefined),
}));

let failures = 0;
mock.module("@/server/commands/queue", () => ({
  loadQueuePage: async () => {
    if (failures-- > 0) throw new Error("connection closed");
    return { waiting: [] };
  },
}));
const realSentry = await import("@repo/sentry");
mock.module("@repo/sentry", () => ({ ...realSentry, reportError: () => {} }));

const { emptyWholeQueue, moveUpInQueue, nextInQueue, openQueue, readQueueNow, saveQueue, takeOutOfQueue } = await import("./queue");
const ANNA = "00000000-0000-4000-8000-000000000001";
const CHANGED = "streamwizard.viewer_queue user-1";

beforeEach(() => {
  [signedIn, taken, calls, told] = [true, [], [], []];
});

test("settings and open or closed go as the streamer, who is in it goes with the service role", async () => {
  for (const { error } of [await openQueue(true), await openQueue(false), await saveQueue(QUEUE_DEFAULTS), await moveUpInQueue(ANNA), await takeOutOfQueue(ANNA), await emptyWholeQueue()]) expect(error).toBeNull();
  expect(calls).toEqual([
    ["open", "theirs", "user-1"],
    ["setOpen", "theirs", "user-1", false],
    ["save", "theirs", "user-1", QUEUE_DEFAULTS],
    ["top", "admin", "user-1", ANNA],
    ["out", "admin", "user-1", { entryId: ANNA }],
    ["empty", "admin", "user-1"],
  ]);
  expect(told).toEqual(Array(6).fill(CHANGED));
});

test("chat hears about the next ones only when there were any", async () => {
  await nextInQueue(3);
  expect(told).toEqual([CHANGED]);
  taken = [{ name: "Anna", game_name: null }];
  await nextInQueue(3);
  expect(told).toEqual([CHANGED, "queue.turn user-1", CHANGED]);
  expect(calls).toEqual(Array(2).fill(["next", "admin", "user-1", { afterRound: 3 }]));
});

test("an open page reads it again once when that fails, and keeps what it has after that", async () => {
  for (const [times, gives] of [[0, { waiting: [] }], [1, { waiting: [] }], [2, null]] as const) {
    failures = times;
    expect(await readQueueNow()).toEqual(gives as never);
  }
  signedIn = false;
  expect(await readQueueNow()).toBeNull();
});

test("says what is wrong, and changes nothing then", async () => {
  expect((await saveQueue({ ...QUEUE_DEFAULTS, players_per_game: 0 })).error).toContain("from 1 to 50");
  expect((await moveUpInQueue("")).error).toContain("not in the queue");
  expect((await nextInQueue(-1)).error).toContain("Refresh");
  signedIn = false;
  for (const { error } of [await openQueue(true), await nextInQueue(1), await emptyWholeQueue(), await saveQueue(QUEUE_DEFAULTS)]) expect(error).toContain("sign in again");
  expect([calls, told]).toEqual([[], []]);
});
