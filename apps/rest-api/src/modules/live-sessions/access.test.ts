import { beforeEach, describe, expect, mock, spyOn, test } from "bun:test";
import * as subscriptions from "@repo/supabase/queries/subscriptions/subscriptions";
import * as bans from "@repo/supabase/queries/users/banned-accounts";
import * as users from "@repo/supabase/queries/users/user";

mock.module("@repo/supabase", () => ({ supabase: {} }));
const runningStream = await import("./running-stream");
const { accountHasLiveAccess, accountMayKeepSessions, accountMayOpenSession } = await import("./access");

const USER = "0e0e0000-0000-4000-8000-000000000001";

/** Plans that may start things: active and trialing. */
const starters = spyOn(subscriptions, "usersWithActiveSubscription");
/** Plans that count: past_due too. */
const holders = spyOn(subscriptions, "usersWithPlan");
const banned = spyOn(bans, "listBannedUserIds");
const profile = spyOn(users, "hasProfile");
const running = spyOn(runningStream, "streamIsRunning");

const pastDue = () => starters.mockResolvedValue(new Set());
const noPlan = () => {
  pastDue();
  holders.mockResolvedValue(new Set());
};

beforeEach(() => {
  starters.mockReset().mockResolvedValue(new Set([USER]));
  holders.mockReset().mockResolvedValue(new Set([USER]));
  banned.mockReset().mockResolvedValue(new Set());
  profile.mockReset().mockResolvedValue(true);
  running.mockReset().mockResolvedValue(true);
});

const QUESTIONS = [
  ["accountHasLiveAccess", accountHasLiveAccess],
  ["accountMayKeepSessions", accountMayKeepSessions],
  ["accountMayOpenSession", accountMayOpenSession],
] as const;

describe.each(QUESTIONS)("%s", (_name, ask) => {
  test("yes with a Cloud OBS plan", async () => {
    expect(await ask(USER)).toBe(true);
    for (const [, ...asked] of [...starters.mock.calls, ...holders.mock.calls]) expect(asked).toEqual([[USER], "cloud_obs"]);
  });

  test("not without the plan, also while a stream is running", async () => {
    noPlan();
    expect(await ask(USER)).toBe(false);
  });

  test("not while the account is banned, plan or not", async () => {
    banned.mockResolvedValue(new Set([USER]));
    expect(await ask(USER)).toBe(false);
    expect(banned).toHaveBeenCalledWith(expect.anything(), [USER]);
  });

  test("not while the account is being deleted: its data is gone, its plan still there", async () => {
    profile.mockResolvedValue(false);
    expect(await ask(USER)).toBe(false);
  });

  test.each([
    ["plan", () => [starters, holders].forEach((read) => read.mockRejectedValue(new Error("database down")))],
    ["ban", () => banned.mockRejectedValue(new Error("database down"))],
    ["profile", () => profile.mockRejectedValue(new Error("database down"))],
  ])("throws when the %s can't be read, instead of saying no", async (_what, breaks) => {
    breaks();
    await expect(ask(USER)).rejects.toThrow("database down");
  });
});

describe("with a past_due plan", () => {
  beforeEach(() => void pastDue());

  test("nothing new starts", async () => {
    expect(await accountHasLiveAccess(USER)).toBe(false);
  });

  test("the sessions the account has go on", async () => {
    expect(await accountMayKeepSessions(USER)).toBe(true);
  });

  test("a session opens only for the stream that is running", async () => {
    expect(await accountMayOpenSession(USER)).toBe(true);
    running.mockResolvedValue(false);
    expect(await accountMayOpenSession(USER)).toBe(false);
  });

  test("throws when that stream can't be read", async () => {
    running.mockRejectedValue(new Error("database down"));
    await expect(accountMayOpenSession(USER)).rejects.toThrow("database down");
  });
});

test("the running stream is only read for a past_due plan", async () => {
  await accountMayOpenSession(USER);
  noPlan();
  await accountMayOpenSession(USER);
  expect(running).not.toHaveBeenCalled();
});
