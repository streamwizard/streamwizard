import { beforeEach, describe, expect, it } from "bun:test";
import type { InactiveAccount } from "@repo/supabase/queries/users/inactive-accounts";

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

function harness(accounts: InactiveAccount[], opts: { claim?: boolean; sendFails?: boolean } = {}) {
  const calls = {
    listedBefore: [] as Date[],
    claims: [] as { userId: string; deletionDueAt: Date; emailSent: boolean }[],
    released: [] as string[],
    sent: [] as { userId: string; email: string; deletionDueAt: Date }[],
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
    claimWarning: async (userId, warning) => {
      calls.claims.push({ userId, ...warning });
      return opts.claim ?? true;
    },
    releaseWarning: async (userId) => {
      calls.released.push(userId);
    },
    sendWarning: async (a) => {
      if (opts.sendFails) throw new Error("PostHog down");
      calls.sent.push({ userId: a.userId, email: a.email, deletionDueAt: a.deletionDueAt });
    },
    deleteAccount: async (userId) => {
      calls.deleted.push(userId);
      return { status: "deleted" };
    },
  });
  return { job, calls };
}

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
    expect(calls.claims[0]).toEqual({ userId: "u1", deletionDueAt: new Date("2027-01-20T12:00:00.000Z"), emailSent: true });
    expect(calls.deleted).toEqual([]);
  });

  it("always gives the full 30 days, also to accounts long past 24 months", async () => {
    const { job, calls } = harness([account({ userId: "old", lastActiveAt: "2020-03-01T00:00:00.000Z" })]);
    await job.sweep();
    expect(calls.claims[0]?.deletionDueAt.toISOString()).toBe(new Date(NOW.getTime() + 30 * DAY).toISOString());
  });

  it("does not mail twice when another run already claimed the warning", async () => {
    const { job, calls } = harness([account({ userId: "u1" })], { claim: false });
    const result = await job.sweep();
    expect(calls.sent).toEqual([]);
    expect(result.warned).toBe(0);
  });

  it("takes the warning back when the email fails, so nobody is deleted unwarned", async () => {
    const { job, calls } = harness([account({ userId: "u1" })], { sendFails: true });
    const result = await job.sweep();
    expect(calls.released).toEqual(["u1"]);
    expect(result.failed).toBe(1);
    expect(reported).toContain("inactive-accounts: warning email");
  });

  it("records a warning without an email for an account that has none", async () => {
    const { job, calls } = harness([account({ userId: "u1", email: null })]);
    const result = await job.sweep();
    expect(calls.sent).toEqual([]);
    expect(calls.claims[0]?.emailSent).toBe(false);
    expect(result.warned).toBe(1);
  });

  it("deletes once the due date has passed and the warning is 30 days old", async () => {
    const warnedAt = new Date(NOW.getTime() - 31 * DAY).toISOString();
    const { job, calls } = harness([
      account({ userId: "due", warnedAt, deletionDueAt: new Date(NOW.getTime() - DAY).toISOString() }),
    ]);
    const result = await job.sweep();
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

  it("stops at the deletion cap and reports it", async () => {
    const warnedAt = new Date(NOW.getTime() - 60 * DAY).toISOString();
    const deletionDueAt = new Date(NOW.getTime() - DAY).toISOString();
    const due = Array.from({ length: MAX_DELETIONS_PER_RUN + 3 }, (_, i) => account({ userId: `u${i}`, warnedAt, deletionDueAt }));
    const { job, calls } = harness(due);
    const result = await job.sweep();
    expect(calls.deleted).toHaveLength(MAX_DELETIONS_PER_RUN);
    expect(result.deleted).toBe(MAX_DELETIONS_PER_RUN);
    expect(reported).toContain("inactive-accounts: cap");
  });

  it("keeps going after one account fails", async () => {
    const warnedAt = new Date(NOW.getTime() - 60 * DAY).toISOString();
    const deletionDueAt = new Date(NOW.getTime() - DAY).toISOString();
    const deleted: string[] = [];
    const job = createInactivitySweep({
    report,
      now: () => NOW,
      clearStaleWarnings: async () => 0,
      listInactive: async () => [account({ userId: "bad", warnedAt, deletionDueAt }), account({ userId: "good", warnedAt, deletionDueAt })],
      claimWarning: async () => true,
      releaseWarning: async () => {},
      sendWarning: async () => {},
      deleteAccount: async (userId) => {
        if (userId === "bad") throw new Error("auth delete failed");
        deleted.push(userId);
        return { status: "deleted" };
      },
    });
    const result = await job.sweep();
    expect(deleted).toEqual(["good"]);
    expect(result).toEqual({ warned: 0, deleted: 1, skipped: 0, failed: 1 });
  });

  it("counts an account with a running Cloud OBS instance as skipped", async () => {
    const job = createInactivitySweep({
    report,
      now: () => NOW,
      clearStaleWarnings: async () => 0,
      listInactive: async () => [
        account({ userId: "obs", warnedAt: new Date(NOW.getTime() - 60 * DAY).toISOString(), deletionDueAt: new Date(NOW.getTime() - DAY).toISOString() }),
      ],
      claimWarning: async () => true,
      releaseWarning: async () => {},
      sendWarning: async () => {},
      deleteAccount: async () => ({ status: "skipped_active_obs" }),
    });
    expect(await job.sweep()).toEqual({ warned: 0, deleted: 0, skipped: 1, failed: 0 });
  });
});
