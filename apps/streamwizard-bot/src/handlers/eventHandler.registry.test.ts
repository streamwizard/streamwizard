import { afterEach, beforeEach, describe, expect, mock, test } from "bun:test";
import { z } from "zod";

let reported: { context: string; extra?: Record<string, unknown> }[] = [];
let logTwitchEvent: () => Promise<void> = async () => {};
let broadcastOverlayEvent: () => Promise<void> = async () => {};
let recordStreamLabels: () => Promise<void> = async () => {};
/** The ids in the database, shared by every bot; set `claimFails` for one that doesn't answer. */
let claimed = new Set<string>();
let claimFails = false;
/** How long the database takes to answer about a message, in ms. */
let claimTakes: Record<string, number> = {};

// The registry wires real handlers and clients at import; each test
// registers its own handlers.
mock.module("./twitch", () => ({ registerTwitchHandlers: () => {} }));
mock.module("@repo/sentry", () => ({
  reportError: (_error: unknown, context: string, extra?: Record<string, unknown>) => {
    reported.push({ context, extra });
  },
}));
// Reports that only know the broadcaster go out under the user it maps to.
mock.module("@repo/supabase", () => ({ supabase: {} }));
mock.module("@repo/supabase/queries/users/broadcaster-error", () => ({
  reportBroadcasterError: (_client: unknown, _error: unknown, context: string, broadcasterId: string, extra?: Record<string, unknown>) => {
    reported.push({ context, extra: { ...extra, userId: `user-of-${broadcasterId}` } });
  },
  userIdForBroadcaster: async (_client: unknown, broadcasterId: string) => `user-of-${broadcasterId}`,
  resetBroadcasterUserIds: () => {},
}));
mock.module("@repo/supabase/queries/stream/events", () => ({
  claimTwitchEventMessage: async (_client: unknown, messageId: string) => {
    if (claimTakes[messageId]) await Bun.sleep(claimTakes[messageId]);
    if (claimFails) return { data: null, error: new Error("no answer") };
    const first = !claimed.has(messageId);
    claimed.add(messageId);
    return { data: first ? [{ message_id: messageId }] : [], error: null };
  },
}));
mock.module("@repo/logger", () => ({ streamEventsLogger: { logTwitchEvent: () => logTwitchEvent() } }));
mock.module("@repo/metrics", () => ({ trackEventSubReceived: () => {} }));
mock.module("../functions/broadcastOverlayEvent", () => ({ broadcastOverlayEvent: () => broadcastOverlayEvent() }));
mock.module("../functions/recordStreamLabels", () => ({ recordStreamLabels: () => recordStreamLabels() }));
mock.module("@repo/twitch-api", () => ({ TwitchApi: class {} }));

const { HandlerRegistry } = await import("./eventHandler");

let messages = 0;
function notification(type: string, event: Record<string, unknown>, messageId = `m${++messages}`) {
  return {
    metadata: { message_id: messageId, message_type: "notification", message_timestamp: "" },
    payload: { subscription: { type, condition: { broadcaster_user_id: "b1" } }, event },
  } as never;
}

describe("HandlerRegistry error reporting", () => {
  beforeEach(() => {
    reported = [];
    logTwitchEvent = async () => {};
    broadcastOverlayEvent = async () => {};
    claimed = new Set();
    claimFails = false;
  });

  test("a throwing handler is reported once, not on every event", async () => {
    const registry = new HandlerRegistry();
    registry.registerTwitchHandler("channel.update", async () => {
      throw new Error("handler broke");
    });

    await registry.processTwitchEvent("channel.update", notification("channel.update", { broadcaster_user_id: "b1" }));
    await registry.processTwitchEvent("channel.update", notification("channel.update", { broadcaster_user_id: "b1" }));

    expect(reported).toEqual([{ context: "eventsub: handler", extra: { type: "channel.update", userId: "user-of-b1" } }]);
  });

  test("a payload that fails its schema skips the handler and is reported once per type", async () => {
    const registry = new HandlerRegistry();
    const handler = mock(async () => {});
    registry.registerTwitchHandler("channel.cheer", handler, z.object({ bits: z.number() }));

    await registry.processTwitchEvent("channel.cheer", notification("channel.cheer", { bits: "lots" }));
    await registry.processTwitchEvent("channel.cheer", notification("channel.cheer", { bits: "lots" }));

    expect(handler).not.toHaveBeenCalled();
    expect(reported).toEqual([{ context: "eventsub: schema mismatch", extra: { type: "channel.cheer", userId: "user-of-b1" } }]);
  });

  test("a failed event-log insert is reported once while it keeps failing", async () => {
    logTwitchEvent = async () => {
      throw new Error("insert failed");
    };
    const registry = new HandlerRegistry();

    await registry.processTwitchEvent("channel.follow", notification("channel.follow", { broadcaster_user_id: "b1" }));
    await registry.processTwitchEvent("channel.follow", notification("channel.follow", { broadcaster_user_id: "b1" }));
    await Bun.sleep(0);

    expect(reported).toEqual([{ context: "eventsub: log event", extra: { type: "channel.follow", userId: "user-of-b1" } }]);
  });

  test("a failed overlay broadcast is reported and the bot handler still runs", async () => {
    broadcastOverlayEvent = async () => {
      throw new Error("ws-server down");
    };
    const registry = new HandlerRegistry();
    const handler = mock(async () => {});
    registry.registerTwitchHandler("channel.subscribe", handler);

    await registry.processTwitchEvent("channel.subscribe", notification("channel.subscribe", { broadcaster_user_id: "b1" }));

    expect(handler).toHaveBeenCalledTimes(1);
    expect(reported).toEqual([{ context: "eventsub: overlay broadcast", extra: { type: "channel.subscribe", userId: "user-of-b1" } }]);
  });
});

describe("what is still running", () => {
  afterEach(() => void ([logTwitchEvent, broadcastOverlayEvent, recordStreamLabels] = [async () => {}, async () => {}, async () => {}]));

  /** Whether the promise is done, without waiting for it. */
  const isDone = async (work: Promise<void>) => {
    let done = false;
    void work.then(() => (done = true));
    await Bun.sleep(0);
    return done;
  };

  test("settled waits for an event, and for what is saved next to it", async () => {
    const [overlay, handled, labels, log] = [Promise.withResolvers<void>(), Promise.withResolvers<void>(), Promise.withResolvers<void>(), Promise.withResolvers<void>()];
    broadcastOverlayEvent = () => overlay.promise;
    logTwitchEvent = () => log.promise;
    recordStreamLabels = () => labels.promise;
    const registry = new HandlerRegistry();
    registry.registerTwitchHandler("channel.follow", () => handled.promise);
    expect(await isDone(registry.settled())).toBe(true);

    void registry.processTwitchEvent("channel.follow", notification("channel.follow", { broadcaster_user_id: "b1" }));
    const settled = registry.settled();
    for (const { resolve } of [overlay, handled, labels, log]) {
      expect(await isDone(settled)).toBe(false);
      resolve();
    }
    expect(await isDone(settled)).toBe(true);
  });
});

describe("a message Twitch delivers twice", () => {
  const cheer = notification("channel.cheer", { broadcaster_user_id: "b1", bits: 100 }, "cheer-1");
  let rows: number;
  let alerts: number;

  beforeEach(() => {
    reported = [];
    claimed = new Set();
    claimFails = false;
    rows = 0;
    alerts = 0;
    logTwitchEvent = async () => void rows++;
    broadcastOverlayEvent = async () => void alerts++;
  });

  /** A bot with a workflow intake and a handler that count what they get. */
  function bot() {
    const registry = new HandlerRegistry();
    const got = { workflows: 0, handled: 0 };
    registry.setWorkflowSink(async () => void got.workflows++);
    for (const type of ["channel.cheer", "channel.chat.message"] as const) {
      registry.registerTwitchHandler(type, async () => void got.handled++);
    }
    return { registry, got };
  }

  test("gives one row, one alert and one workflow start", async () => {
    const { registry, got } = bot();
    await registry.processTwitchEvent("channel.cheer", cheer);
    await registry.processTwitchEvent("channel.cheer", cheer);
    expect({ rows, alerts, ...got }).toEqual({ rows: 1, alerts: 1, workflows: 1, handled: 1 });
  });

  test("also when two bots get it at the same moment", async () => {
    const [a, b] = [bot(), bot()];
    await Promise.all([a, b].map(({ registry }) => registry.processTwitchEvent("channel.cheer", cheer)));
    expect({ rows, alerts, handled: a.got.handled + b.got.handled }).toEqual({ rows: 1, alerts: 1, handled: 1 });
  });

  test("two cheers that look the same are two", async () => {
    const { registry } = bot();
    await registry.processTwitchEvent("channel.cheer", cheer);
    await registry.processTwitchEvent("channel.cheer", notification("channel.cheer", { broadcaster_user_id: "b1", bits: 100 }, "cheer-2"));
    expect({ rows, alerts }).toEqual({ rows: 2, alerts: 2 });
  });

  test("without an answer from the database the alert still plays, and the failure is reported once", async () => {
    claimFails = true;
    const { registry } = bot();
    await registry.processTwitchEvent("channel.cheer", cheer);
    await registry.processTwitchEvent("channel.cheer", cheer);
    expect({ rows, alerts }).toEqual({ rows: 2, alerts: 2 });
    expect(reported).toEqual([{ context: "eventsub: claim message", extra: { type: "channel.cheer", userId: "user-of-b1" } }]);
  });

  test("a slow answer doesn't let a later event of the channel go first", async () => {
    claimTakes = { slow: 40 };
    const registry = new HandlerRegistry();
    const order: string[] = [];
    registry.setWorkflowSink(async ({ messageId }) => void order.push(messageId));
    const send = (messageId: string, channel = "b1") =>
      registry.processTwitchEvent("channel.hype_train.progress", {
        metadata: { message_id: messageId, message_type: "notification", message_timestamp: "" },
        payload: { subscription: { condition: { broadcaster_user_id: channel } }, event: { broadcaster_user_id: channel } },
      } as never);
    await Promise.all([send("slow"), send("next"), send("last"), send("elsewhere", "b2")]);
    expect(order).toEqual(["elsewhere", "slow", "next", "last"]);
  });

  test("chat is passed on without asking", async () => {
    const { registry, got } = bot();
    await registry.processTwitchEvent("channel.chat.message", notification("channel.chat.message", { broadcaster_user_id: "b1" }, "chat-1"));
    expect(claimed.size).toBe(0);
    expect(got.handled).toBe(1);
  });
});
