import { beforeEach, describe, expect, it, mock } from "bun:test";

const CALLBACK = "https://api.example.com/webhooks/twitch/eventsub";
type Sub = { id: string; type: string; status: string; transport: { method: string; callback: string } };

/** What Twitch has for this app. */
let subs: Sub[];
let created: Record<string, unknown>[];

mock.module("@/env", () => ({
  env: { TWITCH_WEBHOOK_SECRET: "test-webhook-secret", TWITCH_CLIENT_ID: "client-1", STREAMWIZARD_API_URL: "https://api.example.com" },
}));
mock.module("@repo/twitch-api", () => ({
  TwitchApi: class {
    eventsub = {
      getSubscriptionsPage: async ({ type }: { type: string }) => ({ data: subs.filter((sub) => sub.type === type) }),
      deleteSubscription: async (id: string) => {
        subs = subs.filter((sub) => sub.id !== id);
      },
      createSubscription: async (options: Record<string, unknown> & Pick<Sub, "type" | "transport">) => {
        created.push(options);
        subs.push({ id: `new-${created.length}`, type: options.type, status: "enabled", transport: options.transport });
      },
    };
  },
}));

const { ensureAppSubscriptions } = await import("./app-subscriptions");

const revoke = (id: string, status: string, callback = CALLBACK): Sub => ({
  id,
  type: "user.authorization.revoke",
  status,
  transport: { method: "webhook", callback },
});

beforeEach(() => {
  subs = [];
  created = [];
});

describe("ensureAppSubscriptions", () => {
  it("subscribes to users who disconnect the app, once", async () => {
    expect(await ensureAppSubscriptions(CALLBACK)).toEqual(["user.authorization.revoke"]);
    expect(created).toEqual([
      {
        type: "user.authorization.revoke",
        version: "1",
        condition: { client_id: "client-1" },
        transport: { method: "webhook", callback: CALLBACK, secret: "test-webhook-secret" },
      },
    ]);
    expect(await ensureAppSubscriptions(CALLBACK)).toEqual([]);
  });

  it("waits for one that Twitch still has to check", async () => {
    subs = [revoke("s1", "webhook_callback_verification_pending")];
    expect(await ensureAppSubscriptions(CALLBACK)).toEqual([]);
  });

  it("replaces a dead one and leaves another environment's alone", async () => {
    const other = revoke("other", "notification_failures_exceeded", "https://other.example.com/webhooks/twitch/eventsub");
    subs = [revoke("dead", "notification_failures_exceeded"), other];
    expect(await ensureAppSubscriptions(CALLBACK)).toEqual(["user.authorization.revoke"]);
    expect(subs.map((sub) => sub.id)).toEqual(["other", "new-1"]);
  });
});
