import { afterAll, beforeAll, beforeEach, describe, expect, it, mock, spyOn } from "bun:test";
import { createHmac, randomUUID } from "node:crypto";
import type { Hono } from "hono";

/** POST /webhooks/twitch/eventsub from the signed request to the answer Twitch gets, with the event handling faked. */

const SECRET = "test-webhook-secret";

mock.module("@/env", () => ({ env: { TWITCH_WEBHOOK_SECRET: SECRET } }));
mock.module("@repo/supabase", () => ({ supabase: {} }));
mock.module("@repo/supabase/queries/users/signed-in-since", () => ({
  hasSignedInSince: async (_client: unknown, _userId: string, since: Date) => lastSignIn > since,
}));
// Spread the real exports: bun shares module mocks across test files.
const realUserQueries = await import("@repo/supabase/queries/users/user");
mock.module("@repo/supabase/queries/users/user", () => ({
  ...realUserQueries,
  // No Twitch link left, so there is nothing to ask Twitch.
  getTwitchUserIdByUserId: async () => null,
}));
mock.module("@repo/supabase/queries/users/deleted-user", () => ({ getDeletedUserIdByTwitchUserId: async () => null }));
mock.module("@repo/supabase/queries/users/twitch-disconnects", () => ({
  recordTwitchDisconnect: async () => {
    if (recordFails) throw new Error("db down");
    disconnected = true;
    return true;
  },
}));
// The real handlers pull in the whole app; the events are faked below.
mock.module("@/modules/eventsub/register", () => ({ registerTwitchHandlers: () => {} }));

let app: Hono;
let outcomes: ("done" | "retry" | "disconnect")[];
/** Whether the wait before the account is deleted has started. */
let disconnected: boolean;
let recordFails: boolean;
let lastSignIn: Date;
let handled: number;

beforeAll(async () => {
  const { handlers } = await import("@/modules/eventsub/registry");
  const { handleUserAuthorizationRevoke } = await import("@/modules/eventsub/handlers/user-authorization-revoke");
  spyOn(handlers, "processTwitchEvent").mockImplementation(async (_type, _data, _condition, happenedBy) => {
    handled++;
    const outcome = outcomes.shift() ?? "done";
    if (outcome !== "disconnect") return outcome;
    return handleUserAuthorizationRevoke("u1", happenedBy).then(
      () => "done",
      () => "retry",
    );
  });
  ({ eventsubRoutes: app } = await import("@/modules/eventsub/routes"));
});

afterAll(() => {
  mock.restore();
});

beforeEach(() => {
  outcomes = [];
  handled = 0;
  disconnected = false;
  recordFails = false;
  lastSignIn = new Date(Date.now() - 60 * 60_000);
});

function notification(type = "notification") {
  const status = type === "revocation" ? "version_removed" : "enabled";
  const body = JSON.stringify({
    subscription: { id: "sub-1", type: "user.authorization.revoke", version: "1", status, condition: {} },
    ...(type === "notification" ? { event: { user_id: "123" } } : {}),
  });
  const id = randomUUID();
  const timestamp = new Date().toISOString();
  return {
    method: "POST",
    body,
    headers: {
      "Twitch-Eventsub-Message-Id": id,
      "Twitch-Eventsub-Message-Timestamp": timestamp,
      "Twitch-Eventsub-Message-Signature": `sha256=${createHmac("sha256", SECRET).update(id + timestamp + body).digest("hex")}`,
      "Twitch-Eventsub-Message-Type": type,
    },
  };
}

describe("EventSub webhook", () => {
  it("answers 503 for an event that has to come again, then handles the redelivery", async () => {
    outcomes = ["retry", "done"];
    const message = notification();

    expect((await app.request("/", message)).status).toBe(503);
    expect((await app.request("/", message)).status).toBe(204);
    expect(handled).toBe(2);
  });

  it("leaves an account alone that signed in between a failed delivery and the next one", async () => {
    outcomes = ["disconnect", "disconnect"];
    const message = notification();

    recordFails = true;
    expect((await app.request("/", message)).status).toBe(503);

    recordFails = false;
    lastSignIn = new Date(Date.now() + 1_000);
    expect((await app.request("/", message)).status).toBe(204);
    expect(disconnected).toBe(false);
  });

  it("starts the wait on the redelivery when nobody signed in", async () => {
    outcomes = ["disconnect", "disconnect"];
    const message = notification();

    recordFails = true;
    await app.request("/", message);
    recordFails = false;
    expect((await app.request("/", message)).status).toBe(204);
    expect(disconnected).toBe(true);
  });

  it("handles a redelivery of a finished event only once", async () => {
    const message = notification();

    expect((await app.request("/", message)).status).toBe(204);
    expect((await app.request("/", message)).status).toBe(204);
    expect(handled).toBe(1);
  });

  it("answers a revocation right away, and a shutdown waits for the clean-up", async () => {
    const { backgroundWork } = await import("@/lib/background-work");
    const cleanUp = Promise.withResolvers<void>();
    const replace = spyOn(await import("@/modules/eventsub/revoked-subscription"), "replaceRevokedSubscription");
    replace.mockImplementation(() => cleanUp.promise);

    expect((await app.request("/", notification("revocation"))).status).toBe(204);
    const context = "eventsub.replace-revoked-subscription";
    expect(backgroundWork.running()).toEqual([expect.objectContaining({ context, subscriptionId: "sub-1" })]);
    cleanUp.resolve();
    await Bun.sleep(0);
    expect(backgroundWork.running()).toEqual([]);
  });
});
