import { beforeEach, describe, expect, it } from "bun:test";
import type { DeleteAccountStatus } from "@repo/supabase/queries/accounts/deletion";
import type { TwitchDisconnect } from "@repo/supabase/queries/users/twitch-disconnects";
import { MAX_DELETIONS_PER_RUN, createTwitchDisconnectSweep } from "./twitch-disconnect-sweep";

const DAY = 24 * 60 * 60 * 1000;
const DISCONNECTED = new Date("2026-12-01T12:00:00.000Z");

/** The database, Twitch and the mailbox, as the sweep sees them. */
let now: Date;
let rows: TwitchDisconnect[];
let lastSignIn: Record<string, Date>;
/** Users whose login still works on Twitch. */
let connected: Set<string>;
let twitchDown: boolean;
let askedTwitch: number;
let emails: Record<string, string | null>;
let mailDown: boolean;
let mailed: { to: string; deletionDueAt: Date }[];
let deleted: string[];
let deletion: (userId: string) => DeleteAccountStatus;
let reported: string[];

const disconnect = (userId: string): TwitchDisconnect => ({
  userId,
  disconnectedAt: DISCONNECTED.toISOString(),
  notifiedAt: null,
  deletionDueAt: null,
});

const hasSignedInSince = async (userId: string, since: Date) => (lastSignIn[userId] ?? new Date(0)) > since;
const isStillDisconnected = async (userId: string, since: Date) => {
  if (await hasSignedInSince(userId, since)) return false;
  askedTwitch++;
  if (twitchDown) throw new Error("Twitch is down");
  return !connected.has(userId);
};

const { sweep } = createTwitchDisconnectSweep({
  now: () => now,
  list: async () => rows.map((row) => ({ ...row })),
  hasSignedInSince,
  isStillDisconnected,
  clear: async ({ userId }) => {
    rows = rows.filter((row) => row.userId !== userId);
  },
  getEmail: async (userId) => (userId in emails ? emails[userId]! : `${userId}@example.com`),
  sendNotice: async ({ to, deletionDueAt }) => {
    if (mailDown) throw new Error("mail is down");
    mailed.push({ to, deletionDueAt });
  },
  confirmNotice: async ({ userId }, notifiedAt, deletionDueAt) => {
    const row = rows.find((r) => r.userId === userId);
    if (!row) return false;
    row.notifiedAt = notifiedAt.toISOString();
    row.deletionDueAt = deletionDueAt.toISOString();
    return true;
  },
  // Asks stillDue first, like the real account deleter does.
  deleteAccount: async (userId, stillDue) => {
    if (!(await stillDue())) return { status: "no_longer_due" };
    const status = deletion(userId);
    if (status === "deleted") {
      deleted.push(userId);
      rows = rows.filter((row) => row.userId !== userId);
    }
    return { status };
  },
  report: (_error, context) => {
    reported.push(context);
  },
});

/** An hourly pass, `days` after the disconnect. */
function after(days: number) {
  now = new Date(DISCONNECTED.getTime() + days * DAY);
  return sweep();
}

beforeEach(() => {
  rows = [disconnect("gone")];
  lastSignIn = {};
  connected = new Set();
  twitchDown = false;
  askedTwitch = 0;
  emails = {};
  mailDown = false;
  mailed = [];
  deleted = [];
  deletion = () => "deleted";
  reported = [];
});

describe("twitch disconnect sweep", () => {
  it("deletes nothing on the first days, emails once, and deletes after 7 days", async () => {
    expect(await after(0)).toEqual({ notified: 1, kept: 0, deleted: 0, failed: 0 });
    expect(mailed).toEqual([{ to: "gone@example.com", deletionDueAt: new Date("2026-12-08T12:00:00.000Z") }]);

    for (const days of [0.1, 1, 6.9]) await after(days);
    expect(deleted).toEqual([]);
    expect(mailed).toHaveLength(1);

    expect(await after(7)).toEqual({ notified: 0, kept: 0, deleted: 1, failed: 0 });
    expect(deleted).toEqual(["gone"]);
  });

  it("keeps an account that signed in again, and still deletes the one that didn't", async () => {
    rows = [disconnect("back"), disconnect("gone")];
    await after(0);
    lastSignIn.back = new Date(DISCONNECTED.getTime() + 3 * DAY);

    expect((await after(4)).kept).toBe(1);
    expect(rows.map((row) => row.userId)).toEqual(["gone"]);
    await after(30);
    expect(deleted).toEqual(["gone"]);
  });

  it("keeps an account that signs in while the deletion starts", async () => {
    await after(0);
    // The list was read before the sign-in; the deleter asks again.
    now = new Date(DISCONNECTED.getTime() + 8 * DAY);
    const { sweep: racing } = createTwitchDisconnectSweep({
      now: () => now,
      list: async () => rows,
      hasSignedInSince: async () => false,
      isStillDisconnected: async () => false,
      clear: async () => {
        rows = [];
      },
      getEmail: async () => null,
      sendNotice: async () => {},
      confirmNotice: async () => true,
      deleteAccount: async (_userId, stillDue) => ({ status: (await stillDue()) ? "deleted" : "no_longer_due" }),
      report: () => {},
    });
    expect(await racing()).toEqual({ notified: 0, kept: 1, deleted: 0, failed: 0 });
    expect(rows).toEqual([]);
  });

  it("neither emails nor deletes an account Twitch still knows", async () => {
    connected.add("gone");
    expect((await after(0)).kept).toBe(1);
    expect(mailed).toEqual([]);

    rows = [disconnect("later")];
    await after(0);
    connected.add("later");
    expect((await after(8)).kept).toBe(1);
    expect(deleted).toEqual([]);
  });

  it("deletes nothing while Twitch can't be asked, and goes on when it can", async () => {
    await after(0);
    twitchDown = true;
    expect(await after(8)).toEqual({ notified: 0, kept: 0, deleted: 0, failed: 1 });
    expect(reported).toEqual(["twitch-disconnects: account"]);
    twitchDown = false;
    expect((await after(8.1)).deleted).toBe(1);
  });

  it("starts the 7 days only when the email went out", async () => {
    mailDown = true;
    for (const days of [0, 3, 10]) await after(days);
    expect(deleted).toEqual([]);

    mailDown = false;
    await after(11);
    await after(17.9);
    expect(deleted).toEqual([]);
    await after(18);
    expect(deleted).toEqual(["gone"]);
  });

  it("never deletes an account it can't email, and doesn't ask Twitch about it every hour", async () => {
    emails.gone = null;
    for (const days of [0, 8, 30]) await after(days);
    expect(deleted).toEqual([]);
    expect(askedTwitch).toBe(0);
    expect(rows).toHaveLength(1);
  });

  it("tries a failed deletion again on the next pass", async () => {
    await after(0);
    deletion = () => {
      throw new Error("auth delete failed");
    };
    expect((await after(7)).failed).toBe(1);
    deletion = () => "deleted";
    expect((await after(7.1)).deleted).toBe(1);
  });

  it("stops at the limit per run and says so", async () => {
    rows = Array.from({ length: MAX_DELETIONS_PER_RUN + 3 }, (_, i) => disconnect(`u${i}`));
    await after(0);
    expect((await after(7)).deleted).toBe(MAX_DELETIONS_PER_RUN);
    expect(reported).toEqual(["twitch-disconnects: cap"]);
    expect((await after(7.1)).deleted).toBe(3);
  });
});
