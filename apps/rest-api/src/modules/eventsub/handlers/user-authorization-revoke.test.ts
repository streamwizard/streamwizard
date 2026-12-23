import { beforeEach, describe, expect, it, mock } from "bun:test";

type Options = { reason: string; revokeTwitch: boolean; stillDue: () => Promise<boolean> };

let deletions: [string, Omit<Options, "stillDue">][];
let failure: Error | null;
/** When the user last signed in; an Error is a check that can't be made. */
let lastSignIn: Date | Error;

mock.module("@repo/supabase", () => ({ supabase: {} }));
// Not a spy: importing the real module needs every service it deletes from. It
// is only wiring and has no test file that could get this fake instead.
mock.module("@/modules/accounts/delete-account", () => ({
  deleteAccount: async (userId: string, { stillDue, ...options }: Options) => {
    if (!(await stillDue())) return { status: "no_longer_due" };
    deletions.push([userId, options]);
    if (failure) throw failure;
    return { status: "deleted" };
  },
}));
mock.module("@repo/supabase/queries/users/deleted-user", () => ({
  getDeletedUserIdByTwitchUserId: async (_client: unknown, twitchUserId: string) => (twitchUserId === "tw1" ? "u1" : null),
}));
mock.module("@repo/supabase/queries/users/signed-in-since", () => ({
  hasSignedInSince: async (_client: unknown, _userId: string, since: Date) => {
    if (lastSignIn instanceof Error) throw lastSignIn;
    return lastSignIn > since;
  },
}));

const { findHalfDeletedUserId, handleUserAuthorizationRevoke } = await import("./user-authorization-revoke");

const revokedAt = new Date("2026-09-20T12:00:00.000Z");

beforeEach(() => {
  deletions = [];
  failure = null;
  lastSignIn = new Date("2026-09-01T12:00:00.000Z");
});

describe("user.authorization.revoke", () => {
  it("deletes the account without the Twitch steps the user already did", async () => {
    await handleUserAuthorizationRevoke("u1", revokedAt);
    expect(deletions).toEqual([["u1", { reason: "twitch_revoked", revokeTwitch: false }]]);
  });

  it("keeps an account that signed in after the revoke", async () => {
    lastSignIn = new Date("2026-09-20T12:03:00.000Z");
    await handleUserAuthorizationRevoke("u1", revokedAt);
    expect(deletions).toEqual([]);
  });

  it("deletes nothing and asks for the event again when the sign-in can't be checked", async () => {
    lastSignIn = new Error("auth down");
    await expect(handleUserAuthorizationRevoke("u1", revokedAt)).rejects.toThrow("auth down");
    expect(deletions).toEqual([]);
  });

  it("passes a failed deletion on, so the event is asked for again", async () => {
    failure = new Error("auth delete failed");
    await expect(handleUserAuthorizationRevoke("u1", revokedAt)).rejects.toThrow("auth delete failed");
  });

  it("finds a user whose data is gone but whose sign-in account is not", async () => {
    expect(await findHalfDeletedUserId("tw1")).toBe("u1");
    expect(await findHalfDeletedUserId("tw2")).toBeNull();
  });
});
