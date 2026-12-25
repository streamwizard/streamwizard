import { beforeEach, describe, expect, it } from "bun:test";
import { type AccountDeleterDeps, AccountDeletionStoppedError, createAccountDeleter, SignInAccountLeftError } from "./deletion";

/** Drives the deletion with every collaborator stubbed and records the order of the steps. */

let steps: string[];
let reported: string[];
let tracked: unknown[];
let waits: number[];

const NOW = Date.parse("2026-12-16T12:00:00.000Z");
const INSTANCES = [{ id: "i1", nodeId: "n1", apiUrl: "https://node.test" }];

const fails = (message: string) => async (): Promise<never> => {
  throw new Error(message);
};

function deps(overrides: Partial<AccountDeleterDeps> = {}): AccountDeleterDeps {
  const step = (name: string) => async () => {
    steps.push(name);
  };
  return {
    getAuthUser: async () => ({ createdAt: "2026-12-06T12:00:00.000Z" }),
    countActiveObsInstances: async () => 0,
    getTwitchUserId: async () => "tw1",
    getDiscordUserId: async () => "d1",
    listDiscordServers: async () => [],
    dropOwnServerRow: async () => false,
    revokeTwitchToken: step("twitch token"),
    deleteEventSubSubscriptions: step("eventsub"),
    leaveDiscord: step("discord"),
    ownGuildId: "own",
    leaveDiscordServer: async ({ guildId, givenRoles }) => {
      steps.push(`leave ${guildId}, ${givenRoles.length} roles`);
    },
    listObsInstances: async () => INSTANCES,
    destroyObsInstances: async (instances, userId) => {
      steps.push(`cloud obs ${instances.map((instance) => instance.id).join(",")} ${userId}`);
      return [];
    },
    deleteTicketFiles: async (userId, deleteObject) => {
      await deleteObject(`ticket-of-${userId}`);
    },
    storage: {
      deleteObject: async (key) => {
        steps.push(`delete ${key}`);
      },
      deletePrefix: async (prefix) => {
        steps.push(`delete ${prefix}*`);
      },
    },
    deleteDiagnosticsFiles: async (userId) => {
      steps.push(`diagnostics files ${userId}`);
    },
    deleteUserData: async (userId, reason, actorUserId) => {
      steps.push(["delete_user_data", userId, reason, actorUserId].filter(Boolean).join(" "));
    },
    deleteAuthUser: step("auth delete"),
    refreshWorkflowLibrary: step("workflow library"),
    revokeSockets: step("sockets"),
    trackDeleted: (_userId, ageDays, reason) => {
      tracked.push({ ageDays, reason });
    },
    report: (_error, context) => {
      reported.push(context);
    },
    now: () => NOW,
    wait: async (ms) => {
      waits.push(ms);
    },
    ...overrides,
  };
}

const CLEAN = { status: "deleted", failedSteps: [] as never[] } as const;

beforeEach(() => {
  steps = [];
  reported = [];
  tracked = [];
  waits = [];
});

describe("account deletion", () => {
  it("runs the full clean-up, data before the sign-in account", async () => {
    expect(await createAccountDeleter(deps())("u1", { reason: "inactive", revokeTwitch: true })).toEqual(CLEAN);
    expect(steps).toEqual([
      "delete ticket-of-u1",
      "twitch token",
      "eventsub",
      "discord",
      "cloud obs i1 u1",
      "delete assets/u1/*",
      "diagnostics files u1",
      "delete_user_data u1 inactive",
      "auth delete",
      "sockets",
      "workflow library",
    ]);
    expect(tracked).toEqual([{ ageDays: 10, reason: "inactive" }]);
  });

  it("names the admin in the deletion's record", async () => {
    await createAccountDeleter(deps())("u1", { reason: "admin", revokeTwitch: true, actorUserId: "boss" });
    expect(steps).toContain("delete_user_data u1 admin boss");
  });

  it("leaves Twitch alone after a Twitch revoke", async () => {
    await createAccountDeleter(deps())("u1", { reason: "twitch_revoked", revokeTwitch: false });
    expect(steps).not.toContain("twitch token");
    expect(steps).not.toContain("eventsub");
    expect(steps).toContain("delete_user_data u1 twitch_revoked");
  });

  it("wipes the data of an account without Twitch or Discord the same way, by its user id", async () => {
    const deleter = createAccountDeleter(deps({ getTwitchUserId: async () => null, getDiscordUserId: async () => null }));
    expect(await deleter("u1", { reason: "admin", revokeTwitch: true, actorUserId: "boss" })).toEqual(CLEAN);
    expect(steps).toEqual([
      "delete ticket-of-u1",
      "cloud obs i1 u1",
      "delete assets/u1/*",
      "diagnostics files u1",
      "delete_user_data u1 admin boss",
      "auth delete",
      "sockets",
      "workflow library",
    ]);
  });

  it("wipes the Discord side of an account without Twitch", async () => {
    const deleter = createAccountDeleter(deps({ getTwitchUserId: async () => null }));
    expect(await deleter("u1", { reason: "inactive", revokeTwitch: true })).toEqual(CLEAN);
    expect(steps).toEqual([
      "delete ticket-of-u1",
      "discord",
      "cloud obs i1 u1",
      "delete assets/u1/*",
      "diagnostics files u1",
      "delete_user_data u1 inactive",
      "auth delete",
      "sockets",
      "workflow library",
    ]);
  });

  it("returns not_found for an account that is already gone", async () => {
    const result = await createAccountDeleter(deps({ getAuthUser: async () => null }))("u1", { reason: "inactive", revokeTwitch: true });
    expect(result).toEqual({ status: "not_found" });
    expect(steps).toEqual([]);
  });
});

describe("when a step fails", () => {
  it("tries an outside step again, and reports nothing when that works", async () => {
    let tries = 0;
    const deleter = createAccountDeleter(
      deps({
        revokeTwitchToken: async () => {
          if (++tries < 3) throw new Error("Twitch is busy");
          steps.push("twitch token");
        },
      }),
    );
    expect(await deleter("u1", { reason: "requested", revokeTwitch: true })).toEqual(CLEAN);
    expect(steps.filter((step) => step === "twitch token")).toHaveLength(1);
    expect(waits).toEqual([1000, 3000]);
    expect(reported).toEqual([]);
  });

  it("names the email that is still on the PostHog person", async () => {
    const deleter = createAccountDeleter(deps({ trackDeleted: fails("no key") }));
    expect(await deleter("u1", { reason: "admin", revokeTwitch: true })).toEqual({ status: "deleted", failedSteps: ["analytics"] });
    expect(reported).toEqual(["accounts.delete: analytics"]);
  });

  it("goes on when an outside step fails, reports it and names it in the result", async () => {
    const deleter = createAccountDeleter(
      deps({ revokeTwitchToken: fails("token already dead"), leaveDiscord: fails("discord down"), listObsInstances: fails("db down") }),
    );
    expect(await deleter("u1", { reason: "inactive", revokeTwitch: true })).toEqual({
      status: "deleted",
      failedSteps: ["twitch_token", "discord", "cloud_obs"],
    });
    expect(reported).toEqual(["accounts.delete: twitch_token", "accounts.delete: discord", "accounts.delete: cloud_obs"]);
    expect(steps).toContain("auth delete");
  });

  it("names the public workflow library when it couldn't be refreshed", async () => {
    const deleter = createAccountDeleter(deps({ refreshWorkflowLibrary: fails("site down") }));
    expect(await deleter("u1", { reason: "inactive", revokeTwitch: true })).toEqual({ status: "deleted", failedSteps: ["workflow_library"] });
  });

  it("reports every Cloud OBS instance its node didn't destroy, and goes on", async () => {
    const extras: unknown[] = [];
    const deleter = createAccountDeleter(
      deps({
        destroyObsInstances: async () => [
          { instanceId: "i1", reason: "node answered 500" },
          { instanceId: "i2", reason: "node has no api_url" },
        ],
        report: (_error, _context, extra) => extras.push(extra),
      }),
    );
    expect(await deleter("u1", { reason: "inactive", revokeTwitch: true })).toEqual({ status: "deleted", failedSteps: ["cloud_obs"] });
    expect(extras).toEqual([
      { userId: "u1", instanceId: "i1" },
      { userId: "u1", instanceId: "i2" },
    ]);
  });

  it("asks no node when the account has no Cloud OBS instance", async () => {
    await createAccountDeleter(deps({ listObsInstances: async () => [] }))("u1", { reason: "inactive", revokeTwitch: true });
    expect(steps.some((step) => step.startsWith("cloud obs"))).toBe(false);
  });

  it("reports kept files when storage isn't configured", async () => {
    const result = await createAccountDeleter(deps({ storage: null }))("u1", { reason: "inactive", revokeTwitch: true });
    expect(result).toEqual({ status: "deleted", failedSteps: ["ticket_files", "media"] });
    expect(reported).toEqual(["accounts.delete: storage"]);
    expect(steps).toContain("auth delete");
  });

  // rest-api's hourly clean-up removes files whose row is gone.
  it("goes on without the files of the diagnostics they sent, whoever deletes the account", async () => {
    for (const reason of ["requested", "inactive", "admin", "twitch_revoked"] as const) {
      const deleter = createAccountDeleter(deps({ deleteDiagnosticsFiles: fails("storage down") }));
      expect(await deleter("u1", { reason, revokeTwitch: true })).toEqual({ status: "deleted", failedSteps: ["diagnostics"] });
    }
  });

  // The ticket rows hold the only record of those files, and the data delete empties them.
  it("keeps everything when the ticket files can't be deleted and the deletion can run again", async () => {
    for (const reason of ["inactive", "admin", "twitch_revoked"] as const) {
      const noFiles = createAccountDeleter(deps({ deleteTicketFiles: fails("r2 down") }));
      await expect(noFiles("u1", { reason, revokeTwitch: true })).rejects.toThrow("r2 down");
      const noDiscord = createAccountDeleter(deps({ getDiscordUserId: fails("db down") }));
      await expect(noDiscord("u1", { reason, revokeTwitch: true })).rejects.toThrow("db down");
    }
    expect(steps).toEqual([]);
  });

  it("goes on without the ticket files for the user's own deletion", async () => {
    const deleter = createAccountDeleter(deps({ deleteTicketFiles: fails("r2 down") }));
    expect(await deleter("u1", { reason: "requested", revokeTwitch: true })).toEqual({ status: "deleted", failedSteps: ["ticket_files"] });
  });

  it("throws and keeps the sign-in account when the data delete fails", async () => {
    const deleter = createAccountDeleter(deps({ deleteUserData: fails("db down") }));
    await expect(deleter("u1", { reason: "inactive", revokeTwitch: true })).rejects.toThrow("db down");
    expect(steps).not.toContain("auth delete");
    expect(tracked).toEqual([]);
  });

  it("says so when only the sign-in account is left, and closes the user's sockets anyway", async () => {
    const deleter = createAccountDeleter(deps({ deleteAuthUser: fails("auth down") }));
    await expect(deleter("u1", { reason: "admin", revokeTwitch: true })).rejects.toBeInstanceOf(SignInAccountLeftError);
    expect(steps.at(-1)).toBe("sockets");
    expect(tracked).toEqual([]);
  });

  it("names the steps that failed before it stopped, in the data delete and in the sign-in delete", async () => {
    const thrown = async (overrides: Partial<AccountDeleterDeps>) => {
      const deleter = createAccountDeleter(deps({ destroyObsInstances: async () => [{ instanceId: "i1", reason: "node is down" }], ...overrides }));
      return deleter("u1", { reason: "admin", revokeTwitch: true }).catch((error: unknown) => error);
    };
    const data = await thrown({ deleteUserData: fails("db down") });
    expect(data).toBeInstanceOf(AccountDeletionStoppedError);
    expect(data).not.toBeInstanceOf(SignInAccountLeftError);
    expect(data).toMatchObject({ failedSteps: ["cloud_obs"], cause: new Error("db down") });

    const signIn = await thrown({ deleteAuthUser: fails("auth down"), revokeSockets: fails("ws down") });
    expect(signIn).toBeInstanceOf(SignInAccountLeftError);
    expect(signIn).toMatchObject({ failedSteps: ["cloud_obs", "sockets"], cause: new Error("auth down") });
  });

  it("tells a failed data delete from a sign-in account that is left for an account without Twitch too", async () => {
    const thrown = async (overrides: Partial<AccountDeleterDeps>) => {
      const deleter = createAccountDeleter(deps({ getTwitchUserId: async () => null, ...overrides }));
      return deleter("u1", { reason: "admin", revokeTwitch: true }).catch((error: unknown) => error);
    };
    const data = await thrown({ deleteUserData: fails("db down") });
    expect(data).toBeInstanceOf(AccountDeletionStoppedError);
    expect(data).not.toBeInstanceOf(SignInAccountLeftError);
    expect(steps).not.toContain("auth delete");

    expect(await thrown({ deleteAuthUser: fails("auth down") })).toBeInstanceOf(SignInAccountLeftError);
  });

  // The data delete does nothing and logs nothing when an earlier run already cleared the rows.
  it("finishes on a second run when only the sign-in account was left", async () => {
    const leftover = deps({
      getTwitchUserId: async () => null,
      getDiscordUserId: async () => null,
      listObsInstances: async () => [],
    });
    expect(await createAccountDeleter(leftover)("u1", { reason: "admin", revokeTwitch: true })).toEqual(CLEAN);
    expect(steps).toEqual([
      "delete ticket-of-u1",
      "delete assets/u1/*",
      "diagnostics files u1",
      "delete_user_data u1 admin",
      "auth delete",
      "sockets",
      "workflow library",
    ]);
  });
});

describe("before anything is deleted", () => {
  it("skips an inactive or banned account with a running Cloud OBS instance, but not a Twitch revoke or the user's own deletion", async () => {
    const withObs = deps({ countActiveObsInstances: async () => 1 });
    for (const reason of ["inactive", "admin"] as const) {
      expect(await createAccountDeleter(withObs)("u1", { reason, revokeTwitch: true })).toEqual({ status: "skipped_active_obs" });
    }
    expect(steps).toEqual([]);
    for (const reason of ["twitch_revoked", "requested"] as const) {
      expect(await createAccountDeleter(withObs)("u1", { reason, revokeTwitch: false })).toEqual(CLEAN);
    }
    expect(steps).toContain("cloud obs i1 u1");
  });

  it("touches nothing when the account is no longer due", async () => {
    const result = await createAccountDeleter(deps())("u1", { reason: "inactive", revokeTwitch: true, stillDue: async () => false });
    expect(result).toEqual({ status: "no_longer_due" });
    expect(steps).toEqual([]);
    expect(tracked).toEqual([]);
  });

  it("deletes nothing when the last check fails", async () => {
    const run = createAccountDeleter(deps())("u1", { reason: "inactive", revokeTwitch: true, stillDue: fails("db down") });
    await expect(run).rejects.toThrow("db down");
    expect(steps).toEqual([]);
  });
});
