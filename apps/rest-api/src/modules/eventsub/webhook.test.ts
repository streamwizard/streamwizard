import { afterAll, beforeAll, beforeEach, describe, expect, it, mock, spyOn } from "bun:test";
import { createHmac, randomUUID } from "node:crypto";
import type { Hono } from "hono";

/** POST /webhooks/twitch/eventsub from the signed request to the answer Twitch gets, with the event handling faked. */

const SECRET = "test-webhook-secret";

mock.module("@/env", () => ({ env: { TWITCH_WEBHOOK_SECRET: SECRET } }));
mock.module("@repo/supabase", () => ({ supabase: {} }));
mock.module("@/modules/accounts/delete-account", () => ({
  deleteAccount: async (_userId: string, { stillDue }: { stillDue: () => Promise<boolean> }) => {
    if (!(await stillDue())) return { status: "no_longer_due" };
    if (deletionFails) throw new Error("db down");
    accountExists = false;
    return { status: "deleted" };
  },
}));
mock.module("@repo/supabase/queries/users/signed-in-since", () => ({
  hasSignedInSince: async (_client: unknown, _userId: string, since: Date) => lastSignIn > since,
}));
// The real handlers pull in the whole app; the events are faked below.
mock.module("@/modules/eventsub/register", () => ({ registerTwitchHandlers: () => {} }));

let app: Hono;
let outcomes: ("done" | "retry" | "delete account")[];
/** The account, as the faked deletion sees it. */
let accountExists: boolean;
let deletionFails: boolean;
let lastSignIn: Date;
let handled: number;

beforeAll(async () => {
  const { handlers } = await import("@/modules/eventsub/registry");
  const { handleUserAuthorizationRevoke } = await import("@/modules/eventsub/handlers/user-authorization-revoke");
  spyOn(handlers, "processTwitchEvent").mockImplementation(async (_type, _data, _condition, happenedBy) => {
    handled++;
    const outcome = outcomes.shift() ?? "done";
    if (outcome !== "delete account") return outcome;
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
  accountExists = true;
  deletionFails = false;
  lastSignIn = new Date(Date.now() - 60 * 60_000);
});

function notification() {
  const body = JSON.stringify({
    subscription: { id: "sub-1", type: "user.authorization.revoke", version: "1", status: "enabled", condition: {} },
    event: { user_id: "123" },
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
      "Twitch-Eventsub-Message-Type": "notification",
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

  it("keeps an account that signed in between a failed deletion and the redelivery", async () => {
    outcomes = ["delete account", "delete account"];
    const message = notification();

    deletionFails = true;
    expect((await app.request("/", message)).status).toBe(503);

    deletionFails = false;
    lastSignIn = new Date(Date.now() + 1_000);
    expect((await app.request("/", message)).status).toBe(204);
    expect(accountExists).toBe(true);
  });

  it("finishes the deletion on the redelivery when nobody signed in", async () => {
    outcomes = ["delete account", "delete account"];
    const message = notification();

    deletionFails = true;
    await app.request("/", message);
    deletionFails = false;
    expect((await app.request("/", message)).status).toBe(204);
    expect(accountExists).toBe(false);
  });

  it("handles a redelivery of a finished event only once", async () => {
    const message = notification();

    expect((await app.request("/", message)).status).toBe(204);
    expect((await app.request("/", message)).status).toBe(204);
    expect(handled).toBe(1);
  });
});
