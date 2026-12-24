import { afterAll, beforeEach, expect, mock, spyOn, test } from "bun:test";
import * as sentry from "@repo/sentry";
import * as broadcasterUser from "@repo/supabase/queries/users/broadcaster-user";
import * as triggers from "@repo/supabase/queries/workflows/triggers";

// A failure in here is reported with the streamer's user id. Their Twitch id stays out of Sentry.

const USER = "11111111-0000-4000-8000-000000000061";
const TWITCH_ID = "404040404";
const queueDown = new Error("queue is down");

const bullmq = { ...(await import("bullmq")) };
mock.module("bullmq", () => ({
  ...bullmq,
  Queue: class {
    add = () => Promise.reject(queueDown);
    close = async () => {};
  },
}));
const report = spyOn(sentry, "reportError");
const resolveUser = spyOn(broadcasterUser, "resolveBroadcasterUserId");
spyOn(triggers, "listActiveWorkflowEventTypes").mockResolvedValue(["stream.follow", "stream.offline"]);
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
