import { beforeEach, describe, expect, it } from "bun:test";
import type { DeleteAccountStatus } from "@repo/supabase/queries/accounts/deletion";
import { createBannedAccountPurge, MAX_PURGES_PER_SWEEP } from "./banned-account-purge";

let reported: string[] = [];

type HarnessOptions = {
  /** What the database answers right before a deletion. */
  stillDue?: (userId: string) => boolean;
  delete?: (userId: string) => DeleteAccountStatus;
};

/** The deletion asks stillDue first, like the real account deleter does. */
function harness(listDue: () => Promise<string[]>, opts: HarnessOptions = {}) {
  const deleted: string[] = [];
  const purge = createBannedAccountPurge({
    listDue,
    isStillDue: async (userId) => opts.stillDue?.(userId) ?? true,
    purge: async (userId, stillDue) => {
      if (!(await stillDue())) return { status: "no_longer_due" };
      const status = opts.delete?.(userId) ?? "deleted";
      if (status === "deleted") deleted.push(userId);
      return { status };
    },
    report: (_error, context) => {
      reported.push(context);
    },
  });
  return { purge, deleted };
}

const ids = (count: number, prefix = "u") => Array.from({ length: count }, (_, i) => `${prefix}${i}`);

describe("banned account purge sweep", () => {
  beforeEach(() => {
    reported = [];
  });

  it("deletes every due account and counts what happened", async () => {
    const { purge, deleted } = harness(async () => ["a", "b", "c", "d"], {
      delete: (userId) => {
        if (userId === "b") return "skipped_active_obs";
        if (userId === "c") return "not_found";
        if (userId === "d") throw new Error("auth delete failed");
        return "deleted";
      },
    });

    expect(await purge.sweep()).toEqual({ due: 4, deleted: 1, skipped: 1, failed: 1 });
    expect(deleted).toEqual(["a"]);
    expect(reported).toEqual(["banned-account-purge.delete", "banned-account-purge.active-obs"]);
  });

  it("keeps an account whose ban was lifted after the list was made", async () => {
    const { purge, deleted } = harness(async () => ["lifted", "banned"], { stillDue: (userId) => userId !== "lifted" });

    expect(await purge.sweep()).toEqual({ due: 2, deleted: 1, skipped: 1, failed: 0 });
    expect(deleted).toEqual(["banned"]);
  });

  it("reports an account with a running Cloud OBS instance and deletes it once that is down", async () => {
    let running = true;
    const { purge, deleted } = harness(async () => ["obs"], { delete: () => (running ? "skipped_active_obs" : "deleted") });

    expect(await purge.sweep()).toEqual({ due: 1, deleted: 0, skipped: 1, failed: 0 });
    expect(reported).toEqual(["banned-account-purge.active-obs"]);
    running = false;
    expect(await purge.sweep()).toEqual({ due: 1, deleted: 1, skipped: 0, failed: 0 });
    expect(deleted).toEqual(["obs"]);
    expect(reported).toHaveLength(1);
  });

  it("stops at the limit per sweep", async () => {
    const { purge, deleted } = harness(async () => ids(MAX_PURGES_PER_SWEEP + 3));
    await purge.sweep();
    expect(deleted).toHaveLength(MAX_PURGES_PER_SWEEP);
  });

  it("counts failed deletions towards the limit", async () => {
    const { purge } = harness(async () => ids(MAX_PURGES_PER_SWEEP + 3), {
      delete: () => {
        throw new Error("auth delete failed");
      },
    });
    expect((await purge.sweep()).failed).toBe(MAX_PURGES_PER_SWEEP);
  });

  it("isn't held up by accounts it has to skip", async () => {
    const { purge, deleted } = harness(async () => [...ids(MAX_PURGES_PER_SWEEP, "obs"), "next"], {
      delete: (userId) => (userId.startsWith("obs") ? "skipped_active_obs" : "deleted"),
    });
    await purge.sweep();
    expect(deleted).toEqual(["next"]);
  });

  it("reports a failed lookup and deletes nothing", async () => {
    const { purge, deleted } = harness(async () => {
      throw new Error("db down");
    });
    expect(await purge.sweep()).toEqual({ due: 0, deleted: 0, skipped: 0, failed: 0 });
    expect(deleted).toEqual([]);
    expect(reported).toEqual(["banned-account-purge.list"]);
  });

  it("ends after the account it is on when it is stopped", async () => {
    const stopping = new AbortController();
    const { purge, deleted } = harness(async () => ["a", "b"], {
      delete: () => {
        stopping.abort();
        return "deleted";
      },
    });
    expect(await purge.sweep(stopping.signal)).toEqual({ due: 2, deleted: 1, skipped: 0, failed: 0 });
    expect(deleted).toEqual(["a"]);
  });
});
