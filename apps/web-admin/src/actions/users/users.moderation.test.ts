import { afterAll, beforeEach, describe, expect, mock, spyOn, test } from "bun:test";
import type { DeleteAccountResult } from "@repo/supabase/queries/accounts/deletion";
import type { AdminUserDetail } from "@repo/supabase/queries/users/admin-users";
import { keepAdminLog } from "@/lib/admin-log/test-admin-log";

// Banning, lifting a ban, deleting an account and changing the admin role:
// who may be acted on, what is called, and what the admin reads when a step
// fails. `calls` holds every write in order.

const ACTOR = "aaaaaaaa-0000-4000-8000-000000000001";
const TARGET = "bbbbbbbb-0000-4000-8000-000000000002";
const FACTOR = "cccccccc-0000-4000-8000-000000000003";

let calls: string[];
let target: AdminUserDetail | null;
let adminRoleId: string | null;
/** The acting admin each role write was made under. */
let roleActors: string[];
/** Steps that throw or answer with an error. */
let broken: Set<string>;
let deletion: () => Promise<DeleteAccountResult>;
let suspendWarnings: string[];
let discordWarnings: string[];

function user(overrides: Partial<AdminUserDetail> = {}): AdminUserDetail {
  return {
    id: TARGET,
    name: "Ann",
    email: "ann@test.local",
    avatarUrl: null,
    createdAt: "2026-01-01T00:00:00.000Z",
    roles: [],
    twitch: {
      userId: "tw1",
      username: "ann_live",
      profileImageUrl: null,
      broadcasterType: null,
      description: null,
      scopes: null,
      scopesSyncedAt: null,
      tokenExpiresAt: null,
      hasToken: true,
      linkedAt: "2026-01-01T00:00:00.000Z",
    },
    discord: null,
    subscriptions: [],
    live: null,
    preferences: null,
    ...overrides,
  };
}

/** Records the call, and fails when the test broke it. */
async function step(name: string): Promise<void> {
  calls.push(name);
  if (broken.has(name)) throw new Error(`${name} failed`);
}
const answer = (name: string) => step(name).then(() => ({ error: null }), (error: unknown) => ({ error }));

// Spread the real exports: bun shares module mocks across test files.
const realAssertAdmin = await import("@/lib/auth/assert-admin");
mock.module("@/lib/auth/assert-admin", () => ({ ...realAssertAdmin, assertAdmin: async () => ACTOR }));
mock.module("@/lib/env", () => ({ env: {} }));
mock.module("next/cache", () => ({ revalidatePath: () => {} }));
const realSentry = await import("@repo/sentry");
mock.module("@repo/sentry", () => ({ ...realSentry, reportError: () => {} }));
const realWsRevoke = await import("@/lib/ws-revoke");
mock.module("@/lib/ws-revoke", () => ({ ...realWsRevoke, revokeWsSockets: async () => {} }));
const realAdmin = await import("@repo/supabase/next/admin");
mock.module("@repo/supabase/next/admin", () => ({
  ...realAdmin,
  createAdminClient: () => ({}),
  supabaseAdmin: {
    auth: {
      admin: {
        updateUserById: (_id: string, fields: { ban_duration: string }) => answer(`ban_duration ${fields.ban_duration}`),
        mfa: {
          listFactors: async () => ({ data: { factors: [] }, error: null }),
          deleteFactor: () => answer("delete factor"),
        },
      },
    },
  },
}));
const adminUsers = await import("@repo/supabase/queries/users/admin-users");
spyOn(adminUsers, "getAdminUser").mockImplementation(async () => target);
spyOn(adminUsers, "revokeUserSessions").mockImplementation(async () => {
  await step("end sessions");
  return 1;
});
const bans = await import("@repo/supabase/queries/users/banned-accounts");
spyOn(bans, "recordPermanentBan").mockImplementation((_client, ban) => step(`record ban ${ban.twitchUserId} ${ban.reason}`));
spyOn(bans, "removePermanentBan").mockImplementation(() => step("clear ban record"));
spyOn(await import("@repo/supabase/queries/workflows/manage"), "switchOffAllWorkflows").mockImplementation(() => step("workflows off"));
spyOn(await import("@repo/supabase/queries/workflows/shared"), "stopSharingAllWorkflows").mockImplementation(() => step("workflows unshared"));
spyOn(await import("@/lib/cms/publish/revalidate"), "revalidateCms").mockImplementation(async (tags, mode) => {
  calls.push(`refresh ${tags.join()} ${mode}`);
  return true;
});
const roles = await import("@repo/supabase/queries/auth/roles");
spyOn(roles, "getAdminRoleId").mockImplementation(async () => adminRoleId);
const grantRole = spyOn(roles, "grantAdminRole").mockImplementation((_client, _userId, actorUserId) => {
  roleActors.push(actorUserId);
  return step("grant role").then(() => "role-new");
});
spyOn(roles, "deleteUserRole").mockImplementation((_client, roleId, actorUserId) => {
  roleActors.push(actorUserId);
  return step(`delete role ${roleId}`);
});
const events = await import("@repo/supabase/queries/platform/events");
spyOn(events, "logPlatformEvent").mockImplementation(async () => {});
const identities = await import("@/lib/platform-events");
spyOn(identities, "actorIdentity").mockImplementation(async () => ({ actor_twitch_username: null, actor_avatar_url: null }));
spyOn(identities, "eventIdentity").mockImplementation(async () => events.toPlatformEventIdentity(null));

const cloudObs = await import("@/lib/users/cloud-obs-access");
spyOn(cloudObs, "suspendCloudObs").mockImplementation(async (_client, userId) => {
  calls.push(`suspend cloud obs ${userId}`);
  return suspendWarnings;
});
spyOn(cloudObs, "applyCloudObsPlan").mockImplementation(async (_client, userId) => {
  calls.push(`apply cloud obs plan ${userId}`);
  return [];
});
spyOn(await import("@/lib/users/discord-bot-access"), "applyDiscordBotAccess").mockImplementation(async (_client, userId, activeBefore) => {
  calls.push(`discord servers ${userId}, ${activeBefore ? `${activeBefore.size} active before` : "nothing comes back"}`);
  return discordWarnings;
});
spyOn(await import("@/lib/users/account-deletion"), "deleteUserAccount").mockImplementation(async (userId, options) => {
  calls.push(`delete account ${userId} by ${options.actorUserId}${options.banDiscord ? " with Discord ban" : ""}`);
  return deletion();
});
const { rows: logRows } = await keepAdminLog();
const { AccountDeletionStoppedError, SignInAccountLeftError } = await import("@repo/supabase/queries/accounts/deletion");

const { banUserAction, deleteUserAction, removeUserTotpAction, setAdminRoleAction, unbanUserAction } = await import("./users");

const ban = (userId = TARGET) => banUserAction(userId, { reason: "spam", banDiscord: false, stopEventSub: false });
const remove = (confirmation = "ann_live", userId = TARGET) => deleteUserAction(userId, { confirmation, banDiscord: false });

beforeEach(() => {
  calls = [];
  target = user();
  adminRoleId = null;
  roleActors = [];
  broken = new Set();
  deletion = async () => ({ status: "deleted", failedSteps: [] });
  suspendWarnings = [];
  discordWarnings = [];
});

afterAll(() => mock.restore());

describe("who may be banned or deleted", () => {
  test("never your own account", async () => {
    target = user({ id: ACTOR });
    expect((await ban(ACTOR)).error).toBeString();
    expect((await remove("ann_live", ACTOR)).error).toBeString();
    expect(calls).toEqual([]);
  });

  test("never another admin", async () => {
    target = user({ roles: ["admin"] });
    expect((await ban()).error).toBe("Remove their admin role first.");
    expect((await remove()).error).toBe("Remove their admin role first.");
    expect(calls).toEqual([]);
  });

  test("a ban needs an existing user", async () => {
    target = null;
    expect((await ban()).error).toBe("User not found.");
    expect(calls).toEqual([]);
  });
});

describe("banUserAction", () => {
  test("bans for good, records it, stops their workflows, ends the sessions, stops Cloud OBS and ingest and tells the Discord bot", async () => {
    expect(await ban()).toEqual({ error: null, warnings: [] });
    expect(calls).toEqual([
      "ban_duration 876000h",
      "record ban tw1 spam",
      "workflows off",
      "workflows unshared",
      "refresh cms:workflows immediate",
      "end sessions",
      `suspend cloud obs ${TARGET}`,
      `discord servers ${TARGET}, nothing comes back`,
    ]);
  });

  test("refreshes the public library also when their workflows couldn't be switched off, but not when they are still shared", async () => {
    broken.add("workflows off");
    expect((await ban()).warnings).toEqual([expect.stringContaining("Couldn't switch their workflows off")]);
    expect(calls).toContain("refresh cms:workflows immediate");

    calls = [];
    broken = new Set(["workflows unshared"]);
    expect((await ban()).warnings).toHaveLength(1);
    expect(calls).not.toContain("refresh cms:workflows immediate");
  });

  test("shows the admin when Cloud OBS couldn't be stopped or the Discord bot couldn't be told", async () => {
    suspendWarnings = ["Still running."];
    discordWarnings = ["Not told."];
    expect(await ban()).toEqual({ error: null, warnings: ["Still running.", "Not told."] });
  });

  test("does nothing else when the ban itself fails", async () => {
    broken.add("ban_duration 876000h");
    expect((await ban()).error).toBeString();
    expect(calls).toEqual(["ban_duration 876000h"]);
  });

  test("a failed side step says how to retry, with what the page offers for a banned user", async () => {
    broken.add("record ban tw1 spam");
    const res = await ban();
    expect(res.warnings).toEqual([expect.stringContaining("Lift the ban, then ban them again")]);
  });
});

describe("unbanUserAction", () => {
  test("lifts the ban, clears its record and brings Cloud OBS and their Discord servers back in line with the plan", async () => {
    expect((await unbanUserAction(TARGET, { unbanDiscord: false })).error).toBeNull();
    expect(calls).toEqual([
      "ban_duration none",
      "clear ban record",
      `apply cloud obs plan ${TARGET}`,
      `discord servers ${TARGET}, 0 active before`,
    ]);
  });

  test("warns when the ban record stays", async () => {
    broken.add("clear ban record");
    const res = await unbanUserAction(TARGET, { unbanDiscord: false });
    expect(res.error).toBeNull();
    expect(res.warnings.join(" ")).toContain("ban record");
  });
});

describe("deleteUserAction", () => {
  test("deletes the account in the admin's name once the typed name matches", async () => {
    expect(await deleteUserAction(TARGET, { confirmation: " ann_live ", banDiscord: true })).toEqual({ error: null, warnings: [] });
    expect(calls).toEqual([`delete account ${TARGET} by ${ACTOR} with Discord ban`]);
  });

  test("refuses another name", async () => {
    expect((await remove("someone_else")).error).toBe("The name doesn't match.");
    expect(calls).toEqual([]);
  });

  test("a running Cloud OBS instance stops the deletion", async () => {
    deletion = async () => ({ status: "skipped_active_obs" });
    expect((await remove()).error).toContain("Cloud OBS");
  });

  test("names every step that failed", async () => {
    deletion = async () => ({ status: "deleted", failedSteps: ["cloud_obs", "media"] });
    const res = await remove();
    expect(res.error).toBeNull();
    expect(res.warnings).toHaveLength(2);
  });

  test("a failed data delete is an error the admin can retry", async () => {
    deletion = async () => {
      throw new Error("db down");
    };
    expect(await remove()).toEqual({ error: "Couldn't delete their data. Try again?", warnings: [] });
  });

  test("shows what failed before the deletion stopped", async () => {
    deletion = async () => {
      throw new AccountDeletionStoppedError(new Error("db down"), ["cloud_obs", "media"]);
    };
    const data = await remove();
    expect(data.error).toContain("Couldn't delete their data");
    expect(data.error).toContain("may be gone");
    expect(data.warnings).toEqual([expect.stringContaining("Cloud OBS"), expect.stringContaining("media library")]);

    deletion = async () => {
      throw new SignInAccountLeftError(new Error("auth down"), ["cloud_obs"]);
    };
    const signIn = await remove();
    expect(signIn.error).toContain("sign-in account");
    expect(signIn.warnings).toEqual([expect.stringContaining("Cloud OBS")]);
  });

  test("with only the sign-in account left, says so and lets the same click finish it", async () => {
    deletion = async () => {
      throw new SignInAccountLeftError(new Error("auth down"), []);
    };
    expect((await remove()).error).toContain("sign-in account");

    // The first run removed the profile.
    target = null;
    deletion = async () => ({ status: "deleted", failedSteps: [] });
    expect(await remove()).toEqual({ error: null, warnings: [] });
  });

  test("says so when there is no such account at all", async () => {
    target = null;
    deletion = async () => ({ status: "not_found" });
    expect((await remove()).error).toBe("User not found.");
  });
});

describe("setAdminRoleAction and removeUserTotpAction", () => {
  test("nobody removes their own admin role or authenticator", async () => {
    adminRoleId = "role-1";
    expect((await setAdminRoleAction(ACTOR, false)).error).toBeString();
    expect((await removeUserTotpAction(ACTOR, FACTOR)).error).toBeString();
    expect(calls).toEqual([]);
  });

  test("removing the role deletes the role that was found", async () => {
    adminRoleId = "role-1";
    expect((await setAdminRoleAction(TARGET, false)).error).toBeNull();
    expect(calls).toEqual(["delete role role-1"]);
    expect(roleActors).toEqual([ACTOR]);
  });

  test("a grant, and taking it back when their sessions can't be ended, name the acting admin", async () => {
    expect((await setAdminRoleAction(TARGET, true)).error).toBeNull();
    expect(calls).toEqual(["end sessions", "grant role", "end sessions"]);
    expect(roleActors).toEqual([ACTOR]);

    // Their sessions end before the grant, and can't be ended after it.
    calls = [];
    grantRole.mockImplementationOnce(async (_client, _userId, actorUserId) => {
      roleActors.push(actorUserId);
      await step("grant role");
      broken.add("end sessions");
      return "role-new";
    });
    expect((await setAdminRoleAction(TARGET, true)).error).toContain("was not granted");
    expect(calls).toEqual(["end sessions", "grant role", "end sessions", "delete role role-new"]);
    expect(roleActors).toEqual([ACTOR, ACTOR, ACTOR]);
  });

  test("says the role is still there when neither the sessions nor the role could be undone", async () => {
    // Their sessions end before the grant, and can't be ended after it.
    broken = new Set(["delete role role-new"]);
    grantRole.mockImplementationOnce(async () => {
      await step("grant role");
      broken.add("end sessions");
      return "role-new";
    });
    const res = await setAdminRoleAction(TARGET, true);
    expect(res.error).toContain("They're an admin now");
    expect(calls).toEqual(["end sessions", "grant role", "end sessions", "delete role role-new"]);
  });

  test("grants nothing when their sessions can't be ended first", async () => {
    broken = new Set(["end sessions"]);
    const res = await setAdminRoleAction(TARGET, true);
    expect(res.error).toContain("not granted");
    expect(calls).toEqual(["end sessions"]);
  });

  test("granting a role that is already there still ends their old sessions", async () => {
    adminRoleId = "role-1";
    expect((await setAdminRoleAction(TARGET, true)).error).toBeNull();
    expect(calls).toEqual(["end sessions"]);
    broken.add("end sessions");
    expect((await setAdminRoleAction(TARGET, true)).error).toBeString();
  });
});

describe("the admin log", () => {
  const row = (action: string, result = "done") => ({ actor_user_id: ACTOR, action, subject_user_id: TARGET, target: null, result });

  test.each([
    ["resetting an authenticator", () => removeUserTotpAction(TARGET, FACTOR), row("users.reset-authenticator")],
    ["granting the admin role", () => setAdminRoleAction(TARGET, true), row("users.grant-admin")],
    ["a ban", () => ban(), row("users.ban")],
    ["lifting a ban", () => unbanUserAction(TARGET, { unbanDiscord: false }), row("users.unban")],
    ["deleting an account", () => remove(), row("users.delete")],
  ])("%s adds one row, with ids only", async (_name, act, expected) => {
    expect((await act()).error).toBeNull();
    expect(logRows).toEqual([expected]);
  });

  test("so does taking the admin role away", async () => {
    adminRoleId = "role-1";
    expect((await setAdminRoleAction(TARGET, false)).error).toBeNull();
    expect(logRows).toEqual([row("users.remove-admin")]);
  });

  test("one that didn't work, or isn't allowed on that account, says so", async () => {
    broken.add("ban_duration 876000h");
    expect((await ban()).error).toBeString();
    broken = new Set(["delete factor"]);
    expect((await removeUserTotpAction(TARGET, FACTOR)).error).toBeString();
    target = user({ roles: ["admin"] });
    expect((await remove()).error).toBeString();
    expect(logRows).toEqual([row("users.ban", "failed"), row("users.reset-authenticator", "failed"), row("users.delete", "failed")]);
  });

  test("input that makes no sense adds nothing", async () => {
    expect((await setAdminRoleAction("not-a-user", true)).error).toBeString();
    expect(logRows).toEqual([]);
  });
});
