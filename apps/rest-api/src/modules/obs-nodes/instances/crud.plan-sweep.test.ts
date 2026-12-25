import { beforeEach, expect, mock, spyOn, test } from "bun:test";
import * as userSessions from "@repo/supabase/queries/ingest/user-sessions";
import * as instances from "@repo/supabase/queries/obs-nodes/instances";
import * as liveStatus from "@repo/supabase/queries/stream/live-status";
import * as subscriptions from "@repo/supabase/queries/subscriptions/subscriptions";
import * as bans from "@repo/supabase/queries/users/banned-accounts";

// Which running instances the node's plan sweep is told to stop, through the
// real rules, with only the queries faked.
const realSupabase = await import("@repo/supabase");
mock.module("@repo/supabase", () => ({ ...realSupabase, supabase: {} }));
mock.module("@/env", () => ({ env: {} }));
const { listUnentitledInstances } = await import("./crud");

const of = (...users: string[]) => async (_client: unknown, userIds: string[]) => new Set(userIds.filter((id) => users.includes(id)));

const running = spyOn(instances, "listRunningObsInstancesByNode");
const starters = spyOn(subscriptions, "usersWithActiveSubscription");
const holders = spyOn(subscriptions, "usersWithPlan");
const banned = spyOn(bans, "listBannedUserIds");
const broadcast = spyOn(liveStatus, "getLiveStreamOfUser");
const sessionSince = spyOn(userSessions, "hasIngestSessionSince");

beforeEach(() => {
  running.mockReset().mockResolvedValue(["paid", "past-due", "no-plan"].map((id) => ({ id: `i-${id}`, user_id: id })) as never);
  starters.mockReset().mockImplementation(of("paid"));
  holders.mockReset().mockImplementation(of("paid", "past-due"));
  banned.mockReset().mockImplementation(of());
  broadcast.mockReset().mockResolvedValue(null);
  sessionSince.mockReset().mockResolvedValue(false);
});

test("a past_due user who isn't live is stopped, as is one without a plan", async () => {
  expect(await listUnentitledInstances("node-a")).toEqual(["i-past-due", "i-no-plan"]);
});

test("a past_due user who is live on Twitch, or has a stream coming in, is not", async () => {
  broadcast.mockResolvedValue({ startedAt: null });
  expect(await listUnentitledInstances("node-a")).toEqual(["i-no-plan"]);
  broadcast.mockResolvedValue(null);
  sessionSince.mockResolvedValue(true);
  expect(await listUnentitledInstances("node-a")).toEqual(["i-no-plan"]);
});

test("a ban stops it, live or not", async () => {
  broadcast.mockResolvedValue({ startedAt: null });
  banned.mockImplementation(of("past-due"));
  expect(await listUnentitledInstances("node-a")).toEqual(["i-past-due", "i-no-plan"]);
});

test("nothing is listed when the live status can't be read", async () => {
  broadcast.mockRejectedValue(new Error("database down"));
  await expect(listUnentitledInstances("node-a")).rejects.toThrow("database down");
});
