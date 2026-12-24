import { afterEach, beforeEach, describe, expect, mock, test } from "bun:test";

const reported: { context: string; extra?: Record<string, unknown> }[] = [];
const sentry = await import("@repo/sentry");
mock.module("@repo/sentry", () => ({
  ...sentry,
  reportError: (_error: unknown, context: string, extra?: Record<string, unknown>) => reported.push({ context, extra }),
}));

const { reportBroadcasterError, userIdForBroadcaster } = await import("./broadcaster-error");
const { resetBroadcasterUserIds } = await import("./broadcaster-user");

function fakeClient(rows: Record<string, string>, fail = false) {
  const lookups: string[] = [];
  const client = {
    from: () => ({
      select: () => ({
        eq: (_column: string, broadcasterId: string) => ({
          maybeSingle: async () => {
            lookups.push(broadcasterId);
            if (fail) return { data: null, error: { message: "db down" } };
            const userId = rows[broadcasterId];
            return { data: userId ? { user_id: userId } : null, error: null };
          },
        }),
      }),
    }),
  };
  return { client: client as never, lookups };
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

describe("reportBroadcasterError", () => {
  beforeEach(() => {
    reported.length = 0;
    resetBroadcasterUserIds();
  });
  afterEach(() => resetBroadcasterUserIds());

  test("reports the user's UUID, never the Twitch id", async () => {
    const { client } = fakeClient({ "111": "user-uuid" });
    reportBroadcasterError(client, new Error("x"), "eventsub.handler", "111", { type: "stream.online" });
    await settle();
    expect(reported).toEqual([{ context: "eventsub.handler", extra: { type: "stream.online", userId: "user-uuid" } }]);
  });

  test("a broadcaster with no account is reported with nothing about them", async () => {
    const { client } = fakeClient({});
    reportBroadcasterError(client, new Error("x"), "eventsub.handler", "222", { type: "channel.follow" });
    await settle();
    expect(reported).toEqual([{ context: "eventsub.handler", extra: { type: "channel.follow" } }]);
  });

  test("a failed lookup still reports, without an id", async () => {
    const { client } = fakeClient({}, true);
    reportBroadcasterError(client, new Error("x"), "eventsub.handler", "333");
    await settle();
    expect(reported).toEqual([{ context: "eventsub.handler", extra: undefined }]);
  });
});

describe("userIdForBroadcaster", () => {
  beforeEach(() => resetBroadcasterUserIds());

  test("caches the mapping, so repeated reports cost one query", async () => {
    const { client, lookups } = fakeClient({ "444": "user-uuid" });
    expect(await userIdForBroadcaster(client, "444")).toBe("user-uuid");
    expect(await userIdForBroadcaster(client, "444")).toBe("user-uuid");
    expect(lookups).toEqual(["444"]);
  });
});
