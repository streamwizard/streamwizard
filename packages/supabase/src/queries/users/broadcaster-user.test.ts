import { afterAll, beforeEach, describe, expect, mock, setSystemTime, test } from "bun:test";

type Row = { data: { user_id: string } | null; error: Error | null };
let row: Row;
let lookups = 0;
let reported: { context: string; extra?: Record<string, unknown> }[] = [];

const realSentry = await import("@repo/sentry");
mock.module("@repo/sentry", () => ({
  ...realSentry,
  reportError: (_error: unknown, context: string, extra?: Record<string, unknown>) => {
    reported.push({ context, extra });
  },
}));

const { resetBroadcasterUserIds, resolveBroadcasterUserId } = await import("./broadcaster-user");

const client = {
  from: () => ({
    select: () => ({
      eq: () => ({
        maybeSingle: async () => {
          lookups++;
          return row;
        },
      }),
    }),
  }),
} as never;
const resolveUserId = (broadcasterId: string) => resolveBroadcasterUserId(client, broadcasterId);

const MINUTE = 60_000;
const found = (userId: string): Row => ({ data: { user_id: userId }, error: null });
const none: Row = { data: null, error: null };
const failed: Row = { data: null, error: new Error("upstream timeout") };

let now = 1_800_000_000_000;
const advance = (ms: number) => setSystemTime((now += ms));

beforeEach(() => {
  advance(0);
  lookups = 0;
  reported = [];
});
afterAll(() => {
  setSystemTime();
  resetBroadcasterUserIds();
});

describe("resolveBroadcasterUserId", () => {
  test("looks a broadcaster up once per ten minutes", async () => {
    row = found("u1");
    expect(await resolveUserId("b1")).toBe("u1");
    expect(await resolveUserId("b1")).toBe("u1");
    expect(lookups).toBe(1);

    advance(10 * MINUTE + 1);
    row = found("u1-new");
    expect(await resolveUserId("b1")).toBe("u1-new");
  });

  test("a broadcaster without an account is null, and found as soon as they have one", async () => {
    row = none;
    expect(await resolveUserId("b2")).toBeNull();
    row = found("u2");
    expect(await resolveUserId("b2")).toBe("u2");
  });

  test("a failed lookup throws when the user was never known", async () => {
    row = failed;
    await expect(resolveUserId("b3")).rejects.toThrow("upstream timeout");
  });

  test("a failed refresh keeps the known user, asks again after 30 seconds and is reported once", async () => {
    row = found("u4");
    await resolveUserId("b4");
    advance(10 * MINUTE + 1);
    lookups = 0;
    row = failed;

    expect(await resolveUserId("b4")).toBe("u4");
    expect(await resolveUserId("b4")).toBe("u4");
    expect(lookups).toBe(1);

    advance(31_000);
    expect(await resolveUserId("b4")).toBe("u4");
    expect(lookups).toBe(2);
    expect(reported).toEqual([{ context: "broadcaster-user.lookup", extra: { userId: "u4" } }]);

    advance(31_000);
    row = found("u4");
    await resolveUserId("b4");
    advance(5 * MINUTE);
    await resolveUserId("b4");
    expect(lookups).toBe(3);
  });

  test("an account that is gone is not brought back by a later failure", async () => {
    row = found("u5");
    await resolveUserId("b5");
    advance(10 * MINUTE + 1);
    row = none;
    expect(await resolveUserId("b5")).toBeNull();
    row = failed;
    await expect(resolveUserId("b5")).rejects.toThrow("upstream timeout");
  });

  test("a mapping last confirmed more than a day ago is not used", async () => {
    row = found("u6");
    await resolveUserId("b6");
    advance(24 * 60 * MINUTE + 1);
    row = failed;
    await expect(resolveUserId("b6")).rejects.toThrow("upstream timeout");
  });
});
