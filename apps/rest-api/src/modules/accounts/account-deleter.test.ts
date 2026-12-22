import { beforeEach, describe, expect, it } from "bun:test";
import { type AccountDeleterDeps, createAccountDeleter } from "./account-deleter";

/** Drives the deletion with every collaborator stubbed and records the order of the steps. */

let steps: string[];
let reported: string[];
let tracked: unknown[];

const NOW = Date.parse("2026-12-16T12:00:00.000Z");

function deps(overrides: Partial<AccountDeleterDeps> = {}): AccountDeleterDeps {
  const step = (name: string) => async () => {
    steps.push(name);
  };
  return {
    getAuthUser: async () => ({ createdAt: "2026-12-06T12:00:00.000Z" }),
    countActiveObsInstances: async () => 0,
    getTwitchUserId: async () => "tw1",
    getDiscordUserId: async () => "d1",
    revokeTwitchToken: step("twitch token"),
    deleteEventSubSubscriptions: step("eventsub"),
    removeVerifiedRole: step("discord role"),
    destroyCloudObsInstances: step("cloud obs"),
    files: { deleteTicketAttachments: step("ticket attachments"), deleteMedia: step("media") },
    deleteUserData: async (twitchUserId, reason) => {
      steps.push(`delete_user_data ${twitchUserId} ${reason}`);
    },
    logDeleted: async (_userId, reason) => {
      steps.push(`user.deleted event ${reason}`);
    },
    deleteAuthUser: step("auth delete"),
    refreshWorkflowLibrary: step("workflow library"),
    revokeSockets: step("sockets"),
    trackDeleted: (_userId, props) => {
      tracked.push(props);
    },
    report: (_error, context) => {
      reported.push(context);
    },
    now: () => NOW,
    ...overrides,
  };
}

beforeEach(() => {
  steps = [];
  reported = [];
  tracked = [];
});

describe("account deletion", () => {
  it("runs the full clean-up for an inactive account, data before the sign-in account", async () => {
    const result = await createAccountDeleter(deps())("u1", { reason: "inactive", revokeTwitch: true });
    expect(result).toEqual({ status: "deleted" });
    expect(steps).toEqual([
      "twitch token",
      "eventsub",
      "discord role",
      "cloud obs",
      "ticket attachments",
      "media",
      "delete_user_data tw1 inactive",
      "auth delete",
      "workflow library",
      "sockets",
    ]);
    expect(tracked).toEqual([{ account_age_days: 10, reason: "inactive" }]);
  });

  it("leaves Twitch alone after a Twitch revoke", async () => {
    await createAccountDeleter(deps())("u1", { reason: "twitch_revoked", revokeTwitch: false });
    expect(steps).not.toContain("twitch token");
    expect(steps).not.toContain("eventsub");
    expect(steps).toContain("delete_user_data tw1 twitch_revoked");
  });

  it("logs user.deleted itself for an account without Twitch or Discord", async () => {
    const deleter = createAccountDeleter(deps({ getTwitchUserId: async () => null, getDiscordUserId: async () => null }));
    await deleter("u1", { reason: "inactive", revokeTwitch: true });
    expect(steps).toEqual(["cloud obs", "media", "user.deleted event inactive", "auth delete", "workflow library", "sockets"]);
  });

  it("goes on when an outside step fails, and reports it", async () => {
    const deleter = createAccountDeleter(
      deps({
        revokeTwitchToken: async () => {
          throw new Error("token already dead");
        },
        removeVerifiedRole: async () => {
          throw new Error("discord down");
        },
      }),
    );
    expect(await deleter("u1", { reason: "inactive", revokeTwitch: true })).toEqual({ status: "deleted" });
    expect(reported).toEqual(["accounts.delete: twitch token", "accounts.delete: discord role"]);
    expect(steps).toContain("auth delete");
  });

  it("reports kept files when R2 isn't configured", async () => {
    await createAccountDeleter(deps({ files: null }))("u1", { reason: "inactive", revokeTwitch: true });
    expect(reported).toEqual(["accounts.delete: r2 files"]);
    expect(steps).toContain("auth delete");
  });

  it("skips an inactive or banned account with a running Cloud OBS instance, but not a Twitch revoke", async () => {
    const withObs = deps({ countActiveObsInstances: async () => 1 });
    for (const reason of ["inactive", "admin"] as const) {
      expect(await createAccountDeleter(withObs)("u1", { reason, revokeTwitch: true })).toEqual({ status: "skipped_active_obs" });
    }
    expect(steps).toEqual([]);
    expect(await createAccountDeleter(withObs)("u1", { reason: "twitch_revoked", revokeTwitch: false })).toEqual({
      status: "deleted",
    });
    expect(steps).toContain("cloud obs");
  });

  it("touches nothing when the account is no longer due", async () => {
    const result = await createAccountDeleter(deps())("u1", { reason: "inactive", revokeTwitch: true, stillDue: async () => false });
    expect(result).toEqual({ status: "no_longer_due" });
    expect(steps).toEqual([]);
    expect(tracked).toEqual([]);
  });

  it("deletes nothing when the last check fails", async () => {
    const stillDue = async () => {
      throw new Error("db down");
    };
    await expect(createAccountDeleter(deps())("u1", { reason: "inactive", revokeTwitch: true, stillDue })).rejects.toThrow("db down");
    expect(steps).toEqual([]);
  });

  it("returns not_found for an account that is already gone", async () => {
    const result = await createAccountDeleter(deps({ getAuthUser: async () => null }))("u1", { reason: "inactive", revokeTwitch: true });
    expect(result).toEqual({ status: "not_found" });
    expect(steps).toEqual([]);
  });

  it("throws and keeps the sign-in account when the data delete fails", async () => {
    const deleter = createAccountDeleter(
      deps({
        deleteUserData: async () => {
          throw new Error("db down");
        },
      }),
    );
    await expect(deleter("u1", { reason: "inactive", revokeTwitch: true })).rejects.toThrow("db down");
    expect(steps).not.toContain("auth delete");
    expect(tracked).toEqual([]);
  });
});
