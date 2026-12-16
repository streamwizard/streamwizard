import { beforeEach, describe, expect, it, mock } from "bun:test";

// Only @repo/sentry is mocked for real; bun's mock.module is process-wide.
let reported: string[] = [];
mock.module("@repo/sentry", () => ({
  reportError: (_error: unknown, context: string) => {
    reported.push(context);
  },
}));
// Every dependency is injected below; the live instance's modules are stubbed
// so importing the file doesn't load the real clients.
mock.module("@/modules/accounts/delete-account", () => ({ deleteAccount: async () => ({ status: "deleted" }) }));

const { createBannedAccountPurge, MAX_PURGES_PER_SWEEP } = await import("@/modules/accounts/banned-account-purge");

const DAY_MS = 24 * 60 * 60 * 1000;
const NOW = Date.parse("2026-12-16T12:00:00Z");

describe("banned account purge sweep", () => {
  beforeEach(() => {
    reported = [];
  });

  it("asks for bans older than 90 days, in a bounded batch", async () => {
    let asked: { before: Date; limit: number } | null = null;
    const purge = createBannedAccountPurge({
      listDue: async (before, limit) => {
        asked = { before, limit };
        return [];
      },
      purge: async () => ({ status: "deleted" }),
      now: () => NOW,
    });

    const result = await purge.sweep();

    expect(result).toEqual({ due: 0, deleted: 0, skipped: 0, failed: 0 });
    expect(asked).not.toBeNull();
    expect(asked!.before.getTime()).toBe(NOW - 90 * DAY_MS);
    expect(asked!.limit).toBe(MAX_PURGES_PER_SWEEP);
  });

  it("deletes every due account and counts what happened", async () => {
    const purged: string[] = [];
    const purge = createBannedAccountPurge({
      listDue: async () => ["a", "b", "c", "d"],
      purge: async (userId) => {
        purged.push(userId);
        if (userId === "b") return { status: "skipped_active_obs" };
        if (userId === "c") return { status: "not_found" };
        if (userId === "d") throw new Error("auth delete failed");
        return { status: "deleted" };
      },
      now: () => NOW,
    });

    const result = await purge.sweep();

    expect(purged).toEqual(["a", "b", "c", "d"]);
    expect(result).toEqual({ due: 4, deleted: 2, skipped: 1, failed: 1 });
    expect(reported).toEqual(["banned-account-purge.delete"]);
  });

  it("reports a failed lookup and deletes nothing", async () => {
    let called = false;
    const purge = createBannedAccountPurge({
      listDue: async () => {
        throw new Error("db down");
      },
      purge: async () => {
        called = true;
        return { status: "deleted" };
      },
    });

    expect(await purge.sweep()).toEqual({ due: 0, deleted: 0, skipped: 0, failed: 0 });
    expect(called).toBe(false);
    expect(reported).toEqual(["banned-account-purge.list"]);
  });

  it("shares one pass between overlapping calls", async () => {
    let lists = 0;
    const purge = createBannedAccountPurge({
      listDue: async () => {
        lists++;
        return [];
      },
      purge: async () => ({ status: "deleted" }),
    });

    await Promise.all([purge.sweep(), purge.sweep()]);
    expect(lists).toBe(1);
  });
});
