import { beforeEach, describe, expect, it, mock } from "bun:test";

/** Disconnects that are recorded, per user. */
let recorded: Record<string, Date>;
let recordFailure: Error | null;
/** When the user last signed in; an Error is a check that can't be made. */
let lastSignIn: Date | Error;
/** What Twitch says about the login of `tw1`; an Error when it can't be asked. */
let accessGone: boolean | Error;
let asked: (string | null)[];
/** Null: an earlier deletion already cleared the data. */
let twitchUserId: string | null;

mock.module("@repo/supabase", () => ({ supabase: {} }));
mock.module("@repo/supabase/queries/users/deleted-user", () => ({
  getDeletedUserIdByTwitchUserId: async (_client: unknown, id: string) => (id === "tw1" ? "u1" : null),
}));
mock.module("@repo/supabase/queries/users/signed-in-since", () => ({
  hasSignedInSince: async (_client: unknown, _userId: string, since: Date) => {
    if (lastSignIn instanceof Error) throw lastSignIn;
    return lastSignIn > since;
  },
}));
// Spread the real exports: bun shares module mocks across test files.
const realUserQueries = await import("@repo/supabase/queries/users/user");
mock.module("@repo/supabase/queries/users/user", () => ({
  ...realUserQueries,
  getTwitchUserIdByUserId: async () => twitchUserId,
}));
mock.module("@repo/supabase/queries/users/twitch-disconnects", () => ({
  recordTwitchDisconnect: async (_client: unknown, userId: string, at: Date) => {
    if (recordFailure) throw recordFailure;
    recorded[userId] = at;
    return true;
  },
}));
mock.module("@repo/twitch-api", () => ({
  TwitchApi: class {
    auth: { isUserAccessGone: () => Promise<boolean> };
    constructor(broadcasterId: string | null = null) {
      this.auth = {
        isUserAccessGone: async () => {
          asked.push(broadcasterId);
          if (accessGone instanceof Error) throw accessGone;
          return accessGone;
        },
      };
    }
  },
}));
// The event must never reach the deletion itself.
mock.module("@/modules/accounts/delete-account", () => ({
  deleteAccount: async () => {
    throw new Error("deleted at once");
  },
}));

const { findHalfDeletedUserId, handleUserAuthorizationRevoke } = await import("./user-authorization-revoke");

const revokedAt = new Date("2026-09-20T12:00:00.000Z");

beforeEach(() => {
  recorded = {};
  recordFailure = null;
  lastSignIn = new Date("2026-09-01T12:00:00.000Z");
  accessGone = true;
  asked = [];
  twitchUserId = "tw1";
});

describe("user.authorization.revoke", () => {
  it("starts the wait and deletes nothing", async () => {
    await handleUserAuthorizationRevoke("u1", revokedAt);
    expect(asked).toEqual(["tw1"]);
    expect(recorded).toEqual({ u1: revokedAt });
  });

  it("does nothing for a user whose login still works on Twitch", async () => {
    accessGone = false;
    await handleUserAuthorizationRevoke("u1", revokedAt);
    expect(recorded).toEqual({});
  });

  it("does nothing for a user who signed in after the revoke", async () => {
    lastSignIn = new Date("2026-09-20T12:03:00.000Z");
    await handleUserAuthorizationRevoke("u1", revokedAt);
    expect(recorded).toEqual({});
  });

  it("asks for the event again when the sign-in or Twitch can't be checked", async () => {
    lastSignIn = new Error("auth down");
    await expect(handleUserAuthorizationRevoke("u1", revokedAt)).rejects.toThrow("auth down");
    lastSignIn = new Date("2026-09-01T12:00:00.000Z");
    accessGone = new Error("Twitch down");
    await expect(handleUserAuthorizationRevoke("u1", revokedAt)).rejects.toThrow("Twitch down");
    expect(recorded).toEqual({});
  });

  it("passes a failed write on, so the event is asked for again", async () => {
    recordFailure = new Error("db down");
    await expect(handleUserAuthorizationRevoke("u1", revokedAt)).rejects.toThrow("db down");
  });

  it("finds a user whose data is gone but whose sign-in account is not", async () => {
    expect(await findHalfDeletedUserId("tw1")).toBe("u1");
    expect(await findHalfDeletedUserId("tw2")).toBeNull();
    // Their login went with the data, so there is nothing left to ask Twitch.
    twitchUserId = null;
    await handleUserAuthorizationRevoke("u1", revokedAt);
    expect(asked).toEqual([]);
    expect(recorded).toEqual({ u1: revokedAt });
  });
});
