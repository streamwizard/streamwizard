import { beforeEach, describe, expect, mock, spyOn, test } from "bun:test";
import * as subscriptions from "@repo/supabase/queries/subscriptions/subscriptions";
import * as bans from "@repo/supabase/queries/users/banned-accounts";
import * as users from "@repo/supabase/queries/users/user";

mock.module("@repo/supabase", () => ({ supabase: {} }));
const { accountHasLiveAccess } = await import("./access");

const USER = "0e0e0000-0000-4000-8000-000000000001";

const plans = spyOn(subscriptions, "usersWithActiveSubscription");
const banned = spyOn(bans, "listBannedUserIds");
const profile = spyOn(users, "hasProfile");

beforeEach(() => {
  plans.mockReset().mockResolvedValue(new Set([USER]));
  banned.mockReset().mockResolvedValue(new Set());
  profile.mockReset().mockResolvedValue(true);
});

describe("accountHasLiveAccess", () => {
  test("an account with a Cloud OBS plan has access", async () => {
    expect(await accountHasLiveAccess(USER)).toBe(true);
    expect(plans).toHaveBeenCalledWith(expect.anything(), [USER], "cloud_obs");
  });

  test("not without the plan", async () => {
    plans.mockResolvedValue(new Set());
    expect(await accountHasLiveAccess(USER)).toBe(false);
  });

  test("not while the account is banned, plan or not", async () => {
    banned.mockResolvedValue(new Set([USER]));
    expect(await accountHasLiveAccess(USER)).toBe(false);
    expect(banned).toHaveBeenCalledWith(expect.anything(), [USER]);
  });

  test("not while the account is being deleted: its data is gone, its plan still there", async () => {
    profile.mockResolvedValue(false);
    expect(await accountHasLiveAccess(USER)).toBe(false);
  });

  test.each([
    ["plan", plans],
    ["ban", banned],
    ["profile", profile],
  ])("throws when the %s can't be read, instead of saying no", async (_what, read) => {
    read.mockRejectedValue(new Error("database down"));
    await expect(accountHasLiveAccess(USER)).rejects.toThrow("database down");
  });
});
