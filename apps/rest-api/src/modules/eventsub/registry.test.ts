import { beforeEach, describe, expect, mock, test } from "bun:test";
import { z } from "zod";

let reported: { context: string; extra?: Record<string, unknown> }[];
let lookup: { data: unknown; error: unknown };

mock.module("@repo/sentry", () => ({
  reportError: (_error: unknown, context: string, extra?: Record<string, unknown>) => {
    reported.push({ context, extra });
  },
}));
mock.module("@repo/supabase", () => ({ supabase: {} }));
// Spread the real exports: bun shares module mocks across test files.
const realUserQueries = await import("@repo/supabase/queries/users/user");
mock.module("@repo/supabase/queries/users/user", () => ({
  ...realUserQueries,
  getTwitchIntegrationByBroadcasterId: async () => lookup,
  getUserPreferencesByUserId: async () => null,
}));
mock.module("@repo/twitch-api", () => ({ TwitchApi: class {} }));
// The real handlers pull in the whole app; each test registers its own.
mock.module("./register", () => ({ registerTwitchHandlers: () => {} }));

const { HandlerRegistry } = await import("./registry");

const condition = { broadcaster_user_id: "b1" };
const event = { broadcaster_user_id: "b1" } as never;
const happenedBy = new Date("2026-09-20T12:00:00.000Z");

beforeEach(() => {
  reported = [];
  lookup = { data: { user_id: "u1" }, error: null };
});

describe("HandlerRegistry", () => {
  test("a throwing handler is reported once, not on every event", async () => {
    const registry = new HandlerRegistry();
    registry.registerTwitchHandler("channel.update", async () => {
      throw new Error("handler broke");
    });

    await registry.processTwitchEvent("channel.update", event, condition, happenedBy);
    await registry.processTwitchEvent("channel.update", event, condition, happenedBy);

    expect(reported).toEqual([{ context: "eventsub: handler", extra: { type: "channel.update", userId: "u1" } }]);
  });

  test("a different error from the same handler gets its own report", async () => {
    const registry = new HandlerRegistry();
    let message = "first failure";
    registry.registerTwitchHandler("stream.offline", async () => {
      throw new Error(message);
    });

    await registry.processTwitchEvent("stream.offline", event, condition, happenedBy);
    message = "second failure";
    await registry.processTwitchEvent("stream.offline", event, condition, happenedBy);

    expect(reported.map((r) => r.context)).toEqual(["eventsub: handler", "eventsub: handler"]);
  });

  test("a payload that fails its schema skips the handler and is reported once per type", async () => {
    const registry = new HandlerRegistry();
    const handler = mock(async () => {});
    registry.registerTwitchHandler("stream.online", handler, z.object({ id: z.string() }));

    await registry.processTwitchEvent("stream.online", event, condition, happenedBy);
    await registry.processTwitchEvent("stream.online", event, condition, happenedBy);

    expect(handler).not.toHaveBeenCalled();
    expect(reported).toEqual([{ context: "eventsub: schema mismatch", extra: { type: "stream.online", userId: "u1" } }]);
  });

  test("a valid payload reaches the handler with nothing reported", async () => {
    const registry = new HandlerRegistry();
    const handler = mock(async () => {});
    registry.registerTwitchHandler("user.authorization.revoke", handler, z.object({ broadcaster_user_id: z.string() }));

    await registry.processTwitchEvent("user.authorization.revoke", event, condition, happenedBy);

    expect(handler).toHaveBeenCalledTimes(1);
    expect(reported).toEqual([]);
  });

  test("an unknown broadcaster is skipped without a report; a failed lookup is reported", async () => {
    const registry = new HandlerRegistry();
    const handler = mock(async () => {});
    registry.registerTwitchHandler("channel.follow", handler);

    lookup = { data: null, error: { code: "PGRST116", message: "no rows" } };
    expect(await registry.processTwitchEvent("channel.follow", event, condition, happenedBy)).toBe("done");
    expect(reported).toEqual([]);

    lookup = { data: null, error: { code: "57014", message: "statement timeout" } };
    expect(await registry.processTwitchEvent("channel.follow", event, condition, happenedBy)).toBe("retry");
    expect(reported.map((r) => r.context)).toEqual(["eventsub: broadcaster lookup"]);
    expect(handler).not.toHaveBeenCalled();
  });

  test("a failed handler asks for a retry only when it was registered as safe to repeat", async () => {
    const registry = new HandlerRegistry();
    const fails = async () => {
      throw new Error("db down");
    };
    registry.registerTwitchHandler("channel.cheer", fails);
    registry.registerTwitchHandler("channel.raid", fails, undefined, { retryOnFailure: true });

    expect(await registry.processTwitchEvent("channel.cheer", event, condition, happenedBy)).toBe("done");
    expect(await registry.processTwitchEvent("channel.raid", event, condition, happenedBy)).toBe("retry");
  });

  test("a payload that fails its schema is never asked for again", async () => {
    const registry = new HandlerRegistry();
    registry.registerTwitchHandler("channel.raid", async () => {}, z.object({ id: z.string() }), { retryOnFailure: true });

    expect(await registry.processTwitchEvent("channel.raid", event, condition, happenedBy)).toBe("done");
  });

  test("a handler that can name the user itself runs without an integration row", async () => {
    const registry = new HandlerRegistry();
    lookup = { data: null, error: { code: "PGRST116", message: "no rows" } };
    let found: string | null = "u9";
    const users: string[] = [];
    registry.registerTwitchHandler(
      "user.authorization.revoke",
      async (_event, { userId }) => {
        users.push(userId);
      },
      undefined,
      { findUserId: async () => found },
    );

    await registry.processTwitchEvent("user.authorization.revoke", event, condition, happenedBy);
    found = null;
    await registry.processTwitchEvent("user.authorization.revoke", event, condition, happenedBy);

    expect(users).toEqual(["u9"]);
  });

  test("a failure while naming the user is reported and asks for a retry", async () => {
    const registry = new HandlerRegistry();
    lookup = { data: null, error: { code: "PGRST116", message: "no rows" } };
    const handler = mock(async () => {});
    registry.registerTwitchHandler("user.authorization.revoke", handler, undefined, {
      findUserId: async () => {
        throw new Error("user lookup failed");
      },
    });

    expect(await registry.processTwitchEvent("user.authorization.revoke", event, condition, happenedBy)).toBe("retry");
    expect(handler).not.toHaveBeenCalled();
    expect(reported.map((r) => r.context)).toEqual(["eventsub: broadcaster lookup"]);
  });

  test("tells the handler by when the event had happened", async () => {
    const registry = new HandlerRegistry();
    const times: Date[] = [];
    registry.registerTwitchHandler("channel.cheer", async (_event, context) => {
      times.push(context.happenedBy);
    });

    await registry.processTwitchEvent("channel.cheer", event, condition, happenedBy);
    expect(times).toEqual([happenedBy]);
  });
});
