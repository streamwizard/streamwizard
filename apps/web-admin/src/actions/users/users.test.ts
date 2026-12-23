import { afterAll, beforeEach, describe, expect, mock, spyOn, test } from "bun:test";

const ACTOR = "aaaaaaaa-0000-4000-8000-000000000001";
const TARGET = "bbbbbbbb-0000-4000-8000-000000000002";
const FACTOR = "cccccccc-0000-4000-8000-000000000003";

let calls: string[] = [];
let dbCalls = 0;
let revokeFails = false;
/** Session revokes that work before they start failing. */
let revokesBeforeFailing = 0;
let roleRow: { id: string } | null = null;
let factors: { id: string }[] = [];
let listFactorsFails = false;
let deleteFactorFails = false;
let discordSignIn: "removed" | "none" | "last_method" = "removed";
let linkedDiscordId: string | null = null;
/** The admin log: action, whom it is about, result. */
let logRows: string[] = [];

const userRoles = {
  select: () => userRoles,
  eq: () => userRoles,
  maybeSingle: async () => ({ data: roleRow, error: null }),
};

// Role writes go through the database functions that take the acting admin.
async function roleRpc(name: string) {
  dbCalls++;
  if (name === "grant_user_role") {
    calls.push("insert-role");
    return { data: "role-1", error: null };
  }
  calls.push("delete-role");
  return { data: null, error: null };
}

// Spread the real exports: bun shares module mocks across test files.
const realAssertAdmin = await import("@/lib/auth/assert-admin");
mock.module("@/lib/auth/assert-admin", () => ({ ...realAssertAdmin, assertAdmin: async () => ACTOR }));
mock.module("@/lib/env", () => ({ env: {} }));
mock.module("next/cache", () => ({ revalidatePath: () => {} }));
const realSentry = await import("@repo/sentry");
mock.module("@repo/sentry", () => ({ ...realSentry, reportError: () => {} }));
const realWsRevoke = await import("@/lib/ws-revoke");
mock.module("@/lib/ws-revoke", () => ({
  ...realWsRevoke,
  revokeWsSockets: async () => {
    calls.push("revoke-sockets");
  },
}));
const realAdmin = await import("@repo/supabase/next/admin");
mock.module("@repo/supabase/next/admin", () => ({
  ...realAdmin,
  createAdminClient: () => ({
    from: () => {
      dbCalls++;
      return userRoles;
    },
    rpc: roleRpc,
  }),
  supabaseAdmin: {
    auth: {
      admin: {
        updateUserById: async () => {
          calls.push("ban");
          return { error: null };
        },
        mfa: {
          listFactors: async () => {
            calls.push("list-factors");
            return listFactorsFails ? { data: null, error: new Error("auth failed") } : { data: { factors }, error: null };
          },
          deleteFactor: async ({ id }: { id: string }) => {
            if (deleteFactorFails) return { error: new Error("auth failed") };
            calls.push(id === FACTOR ? "delete-factor" : `delete-factor:${id}`);
            return { error: null };
          },
        },
      },
    },
  },
}));
const realAdminUsers = await import("@repo/supabase/queries/users/admin-users");
mock.module("@repo/supabase/queries/users/admin-users", () => ({
  ...realAdminUsers,
  getAdminUser: async () => ({ id: TARGET, roles: [], twitch: null, discord: null }),
  removeDiscordSignIn: async (_client: unknown, userId: string) => {
    calls.push(`remove-discord-sign-in ${userId}`);
    return discordSignIn;
  },
  revokeUserSessions: async () => {
    calls.push("revoke-sessions");
    if (revokeFails && revokesBeforeFailing-- <= 0) throw new Error("rpc failed");
    return 1;
  },
}));

const realUserQueries = await import("@repo/supabase/queries/users/user");
mock.module("@repo/supabase/queries/users/user", () => ({
  ...realUserQueries,
  getDiscordUserIdByUserId: async () => linkedDiscordId,
  deleteDiscordIntegration: async (_client: unknown, userId: string) => void calls.push(`delete-discord-link ${userId}`),
}));

const realBanned = await import("@repo/supabase/queries/users/banned-accounts");
mock.module("@repo/supabase/queries/users/banned-accounts", () => ({ ...realBanned, recordPermanentBan: async () => void calls.push("record-ban") }));
const realManage = await import("@repo/supabase/queries/workflows/manage");
mock.module("@repo/supabase/queries/workflows/manage", () => ({ ...realManage, switchOffAllWorkflows: async (_c: unknown, userId: string) => void calls.push(`workflows-off ${userId}`) }));
const realShared = await import("@repo/supabase/queries/workflows/shared");
mock.module("@repo/supabase/queries/workflows/shared", () => ({ ...realShared, stopSharingAllWorkflows: async (_c: unknown, userId: string) => void calls.push(`unshared ${userId}`) }));
const realEvents = await import("@repo/supabase/queries/platform/events");
mock.module("@repo/supabase/queries/platform/events", () => ({ ...realEvents, logPlatformEvent: async () => {} }));

const insertLog = spyOn(await import("@repo/supabase/queries/platform/admin-actions"), "insertAdminAction").mockImplementation(async (_client, row) => {
  logRows.push(`${row.action} ${row.subject_user_id} ${row.result}`);
});
afterAll(() => insertLog.mockRestore());

const { banUserAction, deleteUserAction, removeUserTotpAction, resyncEventSubAction, setAdminRoleAction, unlinkDiscordAction } =
  await import("./users");

beforeEach(() => {
  calls = [];
  dbCalls = 0;
  revokeFails = false;
  revokesBeforeFailing = 0;
  roleRow = null;
  factors = [];
  listFactorsFails = false;
  deleteFactorFails = false;
  discordSignIn = "removed";
  linkedDiscordId = null;
  logRows = [];
});

describe("removeUserTotpAction", () => {
  test("ends every session before and after the factor is deleted", async () => {
    const res = await removeUserTotpAction(TARGET, FACTOR);
    expect(res.error).toBeNull();
    const factorAt = calls.indexOf("delete-factor");
    expect(calls.slice(0, factorAt)).toContain("revoke-sessions");
    expect(calls.slice(factorAt + 1)).toContain("revoke-sessions");
  });

  test("keeps the factor when sessions can't be ended", async () => {
    revokeFails = true;
    const res = await removeUserTotpAction(TARGET, FACTOR);
    expect(res.error).not.toBeNull();
    expect(calls).not.toContain("delete-factor");
  });
});

describe("setAdminRoleAction", () => {
  test("ends the grantee's sessions when the role is granted", async () => {
    const res = await setAdminRoleAction(TARGET, true);
    expect(res.error).toBeNull();
    expect(calls).toEqual(["revoke-sockets", "revoke-sessions", "list-factors", "insert-role", "revoke-sockets", "revoke-sessions"]);
  });

  test("removes every authenticator the account already had, between two session ends and before the grant", async () => {
    factors = [{ id: "factor-a" }, { id: "factor-b" }];
    const res = await setAdminRoleAction(TARGET, true);
    expect(res.error).toBeNull();
    expect(calls).toEqual([
      "revoke-sockets",
      "revoke-sessions",
      "list-factors",
      "delete-factor:factor-a",
      "delete-factor:factor-b",
      "insert-role",
      "revoke-sockets",
      "revoke-sessions",
    ]);
  });

  test("grants nothing and keeps the authenticators when sessions can't be ended first", async () => {
    revokeFails = true;
    factors = [{ id: "factor-a" }];
    const res = await setAdminRoleAction(TARGET, true);
    expect(res.error).toContain("not granted");
    expect(calls).toEqual(["revoke-sockets", "revoke-sessions"]);
  });

  test("grants nothing when the authenticators can't be read or removed", async () => {
    listFactorsFails = true;
    expect((await setAdminRoleAction(TARGET, true)).error).toContain("not granted");
    expect(calls).not.toContain("insert-role");

    calls = [];
    listFactorsFails = false;
    deleteFactorFails = true;
    factors = [{ id: "factor-a" }];
    expect((await setAdminRoleAction(TARGET, true)).error).toContain("not granted");
    expect(calls).not.toContain("insert-role");
  });

  test("takes the role back when sessions can't be ended after the grant", async () => {
    revokeFails = true;
    revokesBeforeFailing = 1;
    const res = await setAdminRoleAction(TARGET, true);
    expect(res.error).not.toBeNull();
    expect(calls.indexOf("delete-role")).toBeGreaterThan(calls.indexOf("insert-role"));
  });

  test("leaves the authenticator of someone who is already an admin", async () => {
    roleRow = { id: "role-1" };
    factors = [{ id: "factor-a" }];
    const res = await setAdminRoleAction(TARGET, true);
    expect(res.error).toBeNull();
    expect(calls).toEqual(["revoke-sockets", "revoke-sessions"]);
  });
});

describe("banUserAction", () => {
  test("switches their workflows off and takes the shared ones out of the library", async () => {
    const res = await banUserAction(TARGET, { reason: "Spam", banDiscord: false, stopEventSub: false });
    expect(res.error).toBeNull();
    expect(calls).toContain("ban");
    expect(calls).toContain(`workflows-off ${TARGET}`);
    expect(calls).toContain(`unshared ${TARGET}`);
    expect(calls).toContain("revoke-sessions");
  });
});

describe("unlinkDiscordAction", () => {
  test("removes the Discord sign-in and the link", async () => {
    linkedDiscordId = "500000000000000001";
    expect(await unlinkDiscordAction(TARGET)).toEqual({ error: null });
    expect(calls).toEqual([`remove-discord-sign-in ${TARGET}`, `delete-discord-link ${TARGET}`]);
    expect(logRows).toEqual([`users.unlink-discord ${TARGET} done`]);
  });

  test("removes a sign-in that was left without a link, and that is in the admin log too", async () => {
    expect(await unlinkDiscordAction(TARGET)).toEqual({ error: null });
    expect(calls).toEqual([`remove-discord-sign-in ${TARGET}`]);
    expect(logRows).toEqual([`users.unlink-discord ${TARGET} done`]);
  });

  test("keeps everything when Discord is their only way to sign in", async () => {
    linkedDiscordId = "500000000000000001";
    discordSignIn = "last_method";
    expect((await unlinkDiscordAction(TARGET)).error).toContain("only way to sign in");
    expect(calls).toEqual([`remove-discord-sign-in ${TARGET}`]);
    expect(logRows).toEqual([`users.unlink-discord ${TARGET} failed`]);
  });

  test("says so when there is no Discord at all", async () => {
    discordSignIn = "none";
    expect((await unlinkDiscordAction(TARGET)).error).toContain("no Discord account linked");
  });
});

describe("bad input", () => {
  // Server actions are public POST endpoints: junk arguments are refused
  // before any database read, session revoke or Twitch/Discord call.
  test("a user id that isn't an id is refused without touching anything", async () => {
    const results = await Promise.all([
      setAdminRoleAction("../../etc", true),
      unlinkDiscordAction("not-an-id"),
      resyncEventSubAction("1 or 1=1"),
      removeUserTotpAction(TARGET, "factor-1"),
    ]);
    for (const res of results) expect(res.error).toBeString();
    expect(calls).toEqual([]);
    expect(dbCalls).toBe(0);
  });

  test("a wrong-typed flag or an overlong reason is refused", async () => {
    const ban = await banUserAction(TARGET, { reason: "x".repeat(5000), banDiscord: false, stopEventSub: false });
    const del = await deleteUserAction(TARGET, { confirmation: "name", banDiscord: "yes" as unknown as boolean });
    expect(ban).toEqual({ error: expect.any(String), warnings: [] });
    expect(del).toEqual({ error: expect.any(String), warnings: [] });
    expect(calls).toEqual([]);
    expect(dbCalls).toBe(0);
  });
});
