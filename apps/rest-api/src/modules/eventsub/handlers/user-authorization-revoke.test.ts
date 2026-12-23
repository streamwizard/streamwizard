import { beforeEach, describe, expect, it, mock } from "bun:test";

let deletions: unknown[][];
let failure: Error | null;

mock.module("@repo/supabase", () => ({ supabase: {} }));
// Not a spy: importing the real module needs every service it deletes from. It
// is only wiring and has no test file that could get this fake instead.
mock.module("@/modules/accounts/delete-account", () => ({
  deleteAccount: async (...args: unknown[]) => {
    deletions.push(args);
    if (failure) throw failure;
    return { status: "deleted" };
  },
}));
mock.module("@repo/supabase/queries/users/deleted-user", () => ({
  getDeletedUserIdByTwitchUserId: async (_client: unknown, twitchUserId: string) => (twitchUserId === "tw1" ? "u1" : null),
}));

const { findHalfDeletedUserId, handleUserAuthorizationRevoke } = await import("./user-authorization-revoke");

beforeEach(() => {
  deletions = [];
  failure = null;
});

describe("user.authorization.revoke", () => {
  it("deletes the account without the Twitch steps the user already did", async () => {
    await handleUserAuthorizationRevoke("u1");
    expect(deletions).toEqual([["u1", { reason: "twitch_revoked", revokeTwitch: false }]]);
  });

  it("passes a failed deletion on, so the event is asked for again", async () => {
    failure = new Error("auth delete failed");
    await expect(handleUserAuthorizationRevoke("u1")).rejects.toThrow("auth delete failed");
  });

  it("finds a user whose data is gone but whose sign-in account is not", async () => {
    expect(await findHalfDeletedUserId("tw1")).toBe("u1");
    expect(await findHalfDeletedUserId("tw2")).toBeNull();
  });
});
