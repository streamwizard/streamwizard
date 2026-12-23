import { beforeEach, describe, expect, it } from "bun:test";
import type { InactiveAccount } from "@repo/supabase/queries/users/inactive-accounts";
import type { DeleteAccountStatus } from "@repo/supabase/queries/accounts/deletion";
import { MAX_DELETIONS_PER_RUN, addMonths, createInactivitySweep } from "./inactivity-sweep";

let reported: string[] = [];
const report = (_error: unknown, context: string) => {
  reported.push(context);
};

const NOW = new Date("2026-12-16T12:00:00.000Z");
const DAY = 24 * 60 * 60 * 1000;

function account(overrides: Partial<InactiveAccount> & { userId: string }): InactiveAccount {
  return {
    email: `${overrides.userId}@example.com`,
    lastActiveAt: "2024-12-01T00:00:00.000Z",
    warnedAt: null,
    deletionDueAt: null,
    ...overrides,
  };
}

type HarnessOptions = {
  claim?: boolean;
  confirm?: boolean;
  releaseFails?: boolean;
  sendFails?: boolean;
  /** What the database answers right before a deletion. */
  stillDue?: (userId: string) => boolean;
  delete?: (userId: string) => DeleteAccountStatus;
};

/** The deletion asks stillDue first, like the real account deleter does. */
function harness(accounts: InactiveAccount[], opts: HarnessOptions = {}) {
  const calls = {
    listedBefore: [] as Date[],
    claims: [] as string[],
    confirmed: [] as { userId: string; deletionDueAt: Date }[],
    released: [] as string[],
    sent: [] as { userId: string; email: string; deletionDueAt: Date }[],
    checked: [] as { userId: string; inactiveBefore: Date }[],
    deleted: [] as string[],
    cleared: 0,
  };
  const job = createInactivitySweep({
    report,
    now: () => NOW,
    clearStaleWarnings: async () => {
      calls.cleared++;
      return 0;
    },
    listInactive: async (before) => {
      calls.listedBefore.push(before);
      return accounts;
    },
    claimWarning: async (userId) => {
      calls.claims.push(userId);
      return opts.claim ?? true;
    },
    confirmWarning: async (userId, deletionDueAt) => {
      calls.confirmed.push({ userId, deletionDueAt });
      return opts.confirm ?? true;
    },
    releaseWarning: async (userId) => {
      if (opts.releaseFails) throw new Error("db down");
      calls.released.push(userId);
    },
    sendWarning: async (a) => {
      if (opts.sendFails) throw new Error("PostHog down");
      calls.sent.push({ userId: a.userId, email: a.email, deletionDueAt: a.deletionDueAt });
    },
    isStillDue: async (userId, inactiveBefore) => {
      calls.checked.push({ userId, inactiveBefore });
      return opts.stillDue?.(userId) ?? true;
    },
    deleteAccount: async (userId, stillDue) => {
      if (!(await stillDue())) return { status: "no_longer_due" };
      const status = opts.delete?.(userId) ?? "deleted";
      if (status === "deleted") calls.deleted.push(userId);
      return { status };
    },
  });
  return { job, calls };
}

/** An account whose warning was sent long enough ago. */
const due = (userId: string) =>
  account({
    userId,
    warnedAt: new Date(NOW.getTime() - 60 * DAY).toISOString(),
    deletionDueAt: new Date(NOW.getTime() - DAY).toISOString(),
  });

beforeEach(() => {
  reported = [];
});

describe("inactive accounts job", () => {
  it("lists accounts whose warning is due: inactive since 24 months minus the notice", async () => {
    const { job, calls } = harness([]);
    await job.sweep();
    expect(calls.cleared).toBe(1);
    expect(calls.listedBefore[0]?.toISOString()).toBe(addMonths(new Date(NOW.getTime() + 30 * DAY), -24).toISOString());
  });

  it("warns an account in its last 30 days, due 24 months after its last activity", async () => {
    const lastActiveAt = "2025-01-20T12:00:00.000Z";
    const { job, calls } = harness([account({ userId: "u1", lastActiveAt })]);
    const result = await job.sweep();
    expect(result.warned).toBe(1);
    expect(calls.sent).toHaveLength(1);
    expect(calls.confirmed).toEqual([{ userId: "u1", deletionDueAt: new Date("2027-01-20T12:00:00.000Z") }]);
    expect(calls.deleted).toEqual([]);
  });

  it("always gives the full 30 days, also to accounts long past 24 months", async () => {
    const { job, calls } = harness([account({ userId: "old", lastActiveAt: "2020-03-01T00:00:00.000Z" })]);
    await job.sweep();
    expect(calls.confirmed[0]?.deletionDueAt.toISOString()).toBe(new Date(NOW.getTime() + 30 * DAY).toISOString());
  });

  it("does not mail twice when another run already claimed the warning", async () => {
    const { job, calls } = harness([account({ userId: "u1" })], { claim: false });
    const result = await job.sweep();
    expect(calls.sent).toEqual([]);
    expect(result.warned).toBe(0);
  });

  it("records no warning when the email fails, and tries again on the next run", async () => {
    const { job, calls } = harness([account({ userId: "u1" })], { sendFails: true });
    expect(await job.sweep()).toEqual({ warned: 0, deleted: 0, skipped: 0, failed: 1 });
    expect(calls.confirmed).toEqual([]);
    expect(calls.released).toEqual(["u1"]);
    expect(reported).toContain("inactive-accounts: warning email");
    await job.sweep();
    expect(calls.claims).toEqual(["u1", "u1"]);
    expect(calls.deleted).toEqual([]);
  });

  it("still records no warning when the claim can't be given back either", async () => {
    const { job, calls } = harness([account({ userId: "u1" }), account({ userId: "u2" })], { sendFails: true, releaseFails: true });
    await job.sweep();
    expect(calls.confirmed).toEqual([]);
    expect(calls.claims).toEqual(["u1", "u2"]);
  });

  it("reports a sent warning that could not be recorded and doesn't count it", async () => {
    const { job, calls } = harness([account({ userId: "u1" })], { confirm: false });
    expect(await job.sweep()).toEqual({ warned: 0, deleted: 0, skipped: 0, failed: 1 });
    expect(calls.sent).toHaveLength(1);
    expect(reported).toEqual(["inactive-accounts: account"]);
  });

  it("leaves an account without an email address alone", async () => {
    const { job, calls } = harness([account({ userId: "none", email: null }), account({ userId: "blank", email: "  " })]);
    expect(await job.sweep()).toEqual({ warned: 0, deleted: 0, skipped: 2, failed: 0 });
    expect(calls.claims).toEqual([]);
    expect(calls.confirmed).toEqual([]);
    expect(calls.deleted).toEqual([]);
  });

  it("deletes once the due date has passed and the warning is 30 days old", async () => {
    const warnedAt = new Date(NOW.getTime() - 31 * DAY).toISOString();
    const { job, calls } = harness([
      account({ userId: "due", warnedAt, deletionDueAt: new Date(NOW.getTime() - DAY).toISOString() }),
    ]);
    const result = await job.sweep();
    expect(calls.checked).toEqual([{ userId: "due", inactiveBefore: addMonths(NOW, -24) }]);
    expect(calls.deleted).toEqual(["due"]);
    expect(result.deleted).toBe(1);
  });

  it("waits while the due date or the 30-day notice hasn't passed", async () => {
    const { job, calls } = harness([
      account({ userId: "not-due", warnedAt: new Date(NOW.getTime() - 40 * DAY).toISOString(), deletionDueAt: new Date(NOW.getTime() + DAY).toISOString() }),
      // A due date in the past but a warning younger than 30 days.
      account({ userId: "young-warning", warnedAt: new Date(NOW.getTime() - 10 * DAY).toISOString(), deletionDueAt: new Date(NOW.getTime() - DAY).toISOString() }),
    ]);
    await job.sweep();
    expect(calls.deleted).toEqual([]);
    expect(calls.sent).toEqual([]);
  });

  it("doesn't delete someone who came back while the run was busy", async () => {
    const { job, calls } = harness([due("back"), due("gone")], { stillDue: (userId) => userId !== "back" });
    expect(await job.sweep()).toEqual({ warned: 0, deleted: 1, skipped: 1, failed: 0 });
    expect(calls.deleted).toEqual(["gone"]);
  });

  it("stops at the deletion cap, reports it and still warns the rest", async () => {
    const accounts = Array.from({ length: MAX_DELETIONS_PER_RUN + 3 }, (_, i) => due(`u${i}`));
    const { job, calls } = harness([...accounts, account({ userId: "new" })]);
    const result = await job.sweep();
    expect(calls.deleted).toHaveLength(MAX_DELETIONS_PER_RUN);
    expect(result.deleted).toBe(MAX_DELETIONS_PER_RUN);
    expect(calls.sent.map((s) => s.userId)).toEqual(["new"]);
    expect(reported).toContain("inactive-accounts: cap");
  });

  it("counts failed deletions towards the cap", async () => {
    let tried = 0;
    const accounts = Array.from({ length: MAX_DELETIONS_PER_RUN + 3 }, (_, i) => due(`u${i}`));
    const { job } = harness(accounts, {
      delete: () => {
        tried++;
        throw new Error("auth delete failed");
      },
    });
    expect((await job.sweep()).failed).toBe(MAX_DELETIONS_PER_RUN);
    expect(tried).toBe(MAX_DELETIONS_PER_RUN);
  });

  it("keeps going after one account fails", async () => {
    const { job, calls } = harness([due("bad"), due("good")], {
      delete: (userId) => {
        if (userId === "bad") throw new Error("auth delete failed");
        return "deleted";
      },
    });
    expect(await job.sweep()).toEqual({ warned: 0, deleted: 1, skipped: 0, failed: 1 });
    expect(calls.deleted).toEqual(["good"]);
  });

  it("counts an account with a running Cloud OBS instance as skipped", async () => {
    const { job } = harness([due("obs")], { delete: () => "skipped_active_obs" });
    expect(await job.sweep()).toEqual({ warned: 0, deleted: 0, skipped: 1, failed: 0 });
  });

  it("ends after the account it is on when it is stopped", async () => {
    const stopping = new AbortController();
    const due = { warnedAt: "2026-11-01T00:00:00.000Z", deletionDueAt: "2026-12-10T00:00:00.000Z" };
    const { job, calls } = harness([account({ userId: "a", ...due }), account({ userId: "b", ...due })], {
      delete: () => {
        stopping.abort();
        return "deleted";
      },
    });
    expect((await job.sweep(stopping.signal)).deleted).toBe(1);
    expect(calls.deleted).toEqual(["a"]);
  });
});
