import { afterAll, beforeEach, expect, mock, spyOn, test } from "bun:test";
import * as sentry from "@repo/sentry";
import * as broadcasterUser from "@repo/supabase/queries/users/broadcaster-user";
import * as triggers from "@repo/supabase/queries/workflows/triggers";
import { memberJoined } from "@repo/workflows/events/discord";

// A failure in here is reported with the streamer's user id. Their Twitch id stays out of Sentry.

const USER = "11111111-0000-4000-8000-000000000061";
const TWITCH_ID = "404040404";
const queueDown = new Error("queue is down");
const add = mock();
const runCommand = mock(async (..._args: unknown[]) => 1);
const set = mock(async (..._args: unknown[]) => "OK");
/** Resolves once Redis was reached for the first time. */
let ready: Promise<unknown>;

const bullmq = { ...(await import("bullmq")) };
mock.module("bullmq", () => ({
  ...bullmq,
  Queue: class {
    add = add;
    waitUntilReady = () => ready;
    close = async () => {};
    getBackend = () => ({ client: Promise.resolve({ set, defineCommand: () => {}, runCommand }) });
  },
}));
const report = spyOn(sentry, "reportError");
const resolveUser = spyOn(broadcasterUser, "resolveBroadcasterUserId");
const listTypes = spyOn(triggers, "listActiveWorkflowEventTypes").mockResolvedValue(["stream.follow", "stream.offline"]);
afterAll(() => {
  mock.restore();
  mock.module("bullmq", () => bullmq);
});

const { createLiveWorkflowIntake } = await import("./live");

// A new one per test: it reports the same failure once an hour.
const createIntake = () => createLiveWorkflowIntake({ redisUrl: "redis://127.0.0.1:1", client: {} as never, source: "bot" })!;

const follow = {
  subscriptionType: "channel.follow",
  messageId: "m1",
  timestamp: "2027-01-10T12:00:00Z",
  broadcasterId: TWITCH_ID,
  event: {
    user_id: "1",
    user_login: "viewer",
    user_name: "Viewer",
    broadcaster_user_id: TWITCH_ID,
    broadcaster_user_login: "streamer",
    broadcaster_user_name: "Streamer",
    followed_at: "2027-01-10T12:00:00Z",
  },
};

beforeEach(() => {
  add.mockReset().mockRejectedValue(queueDown);
  ready = Promise.resolve();
  report.mockReset().mockReturnValue(undefined);
  resolveUser.mockReset().mockResolvedValue(USER);
});

/** The report of a Twitch event waits for a lookup, which nobody awaits. */
const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

test("a Twitch event that can't be queued is reported under the streamer's user id", async () => {
  await createIntake().send(follow);
  await settle();
  expect(report.mock.calls).toEqual([[queueDown, "workflows.intake", { source: "bot", type: "channel.follow", userId: USER }]]);
});

test("a channel that can't be looked up is reported without anyone's id", async () => {
  const dbDown = new Error("database is down");
  resolveUser.mockRejectedValue(dbDown);
  await createIntake().send(follow);
  await settle();
  expect(report.mock.calls).toEqual([[dbDown, "workflows.intake", { source: "bot", type: "channel.follow" }]]);
});

test("an event of a known user is reported under their id", async () => {
  await createIntake().submit(USER, {
    provider: "twitch",
    id: "offline-1",
    broadcasterId: TWITCH_ID,
    occurredAt: "2027-01-10T12:00:00Z",
    type: "stream.offline",
    data: {},
  });
  expect(report.mock.calls).toEqual([[queueDown, "workflows.intake", { source: "bot", type: "stream.offline", userId: USER }]]);
});

const joined = memberJoined({
  broadcasterId: TWITCH_ID,
  server: { id: "100000000000000001", name: "Server" },
  member: { id: "200000000000000002", name: "Member" },
  at: new Date("2027-01-10T12:00:00Z"),
});

test("an event the caller knows a workflow for is queued without a look at the database", async () => {
  add.mockResolvedValue(undefined);
  listTypes.mockClear();
  const intake = createIntake();
  await settle();
  expect(await intake.handIn(USER, joined)).toBe(true);
  expect(add.mock.calls).toEqual([["event", { event: joined, userId: USER, chainDepth: 0, test: false }, { jobId: `evt_discord_${joined.id}` }]]);
  expect(listTypes).not.toHaveBeenCalled();
});

test("the caller hears it when the queue doesn't take an event", async () => {
  const intake = createIntake();
  await settle();
  expect(await intake.handIn(USER, joined)).toBe(false);
  expect(report.mock.calls).toEqual([[queueDown, "workflows.intake", { source: "bot", type: "discord.member_joined", userId: USER }]]);
});

test("nothing is kept for later while Redis was never there", async () => {
  ready = new Promise(() => {});
  const intake = createIntake();
  await settle();
  expect(await intake.handIn(USER, joined)).toBe(false);
  expect(add).not.toHaveBeenCalled();
  expect(report).toHaveBeenCalledTimes(1);
});

test("where a command can be answered is in Redis before its event is, for as long as Discord takes an answer", async () => {
  const order: string[] = [];
  set.mockImplementation(async () => (order.push("answer"), "OK"));
  add.mockReset().mockImplementation(async () => void order.push("event"));
  const to = { applicationId: "123", token: "secret" };
  const intake = createIntake();
  await settle();
  expect(await intake.handIn(USER, joined, to)).toBe(true);
  expect(order).toEqual(["answer", "event"]);
  expect(set.mock.calls.at(-1)).toEqual([`wf:answer:${joined.id}`, JSON.stringify(to), { EX: 840 }]);
  expect(JSON.stringify(add.mock.calls)).not.toContain("secret");
});

test("the first answer to a command is taken once, and never while Redis is away", async () => {
  const intake = createIntake();
  expect(await intake.takeFirstAnswer(USER, "e1")).toBe(true);
  expect(runCommand.mock.calls.at(-1)).toEqual(["takeFirstAnswer", ["wf:answer:e1:first", 840]]);
  runCommand.mockResolvedValueOnce(0);
  expect(await intake.takeFirstAnswer(USER, "e1")).toBe(false);
  runCommand.mockRejectedValueOnce(new Error("away"));
  expect(await intake.takeFirstAnswer(USER, "e1")).toBe(false);
  expect(report).toHaveBeenCalledTimes(1);
});

test("chat is counted for timers per channel, and a Redis that is away stops nothing", async () => {
  runCommand.mockClear();
  const intake = createIntake();
  await settle();
  await intake.countTimerChat(new Map([[TWITCH_ID, 3], ["505050505", 1]]));
  expect(runCommand.mock.calls).toEqual([
    ["addTimerChat", [`timers:chat:${TWITCH_ID}`, 3]],
    ["addTimerChat", ["timers:chat:505050505", 1]],
  ]);
  runCommand.mockRejectedValueOnce(new Error("away"));
  await intake.countTimerChat(new Map([[TWITCH_ID, 1]]));
  expect(report).toHaveBeenCalledTimes(1);
});
