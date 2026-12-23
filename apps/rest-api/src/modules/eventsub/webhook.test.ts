import { afterAll, beforeAll, beforeEach, describe, expect, it, mock, spyOn } from "bun:test";
import { createHmac, randomUUID } from "node:crypto";
import type { Hono } from "hono";

/** POST /webhooks/twitch/eventsub from the signed request to the answer Twitch gets, with the event handling faked. */

const SECRET = "test-webhook-secret";

mock.module("@/env", () => ({ env: { TWITCH_WEBHOOK_SECRET: SECRET } }));
mock.module("@repo/supabase", () => ({ supabase: {} }));
// The real handlers pull in the whole app; the events are faked below.
mock.module("@/modules/eventsub/register", () => ({ registerTwitchHandlers: () => {} }));

let app: Hono;
let outcomes: ("done" | "retry")[];
let handled: number;

beforeAll(async () => {
  const { handlers } = await import("@/modules/eventsub/registry");
  spyOn(handlers, "processTwitchEvent").mockImplementation(async () => {
    handled++;
    return outcomes.shift() ?? "done";
  });
  ({ eventsubRoutes: app } = await import("@/modules/eventsub/routes"));
});

afterAll(() => {
  mock.restore();
});

beforeEach(() => {
  outcomes = [];
  handled = 0;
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

  it("handles a redelivery of a finished event only once", async () => {
    const message = notification();

    expect((await app.request("/", message)).status).toBe(204);
    expect((await app.request("/", message)).status).toBe(204);
    expect(handled).toBe(1);
  });
});
