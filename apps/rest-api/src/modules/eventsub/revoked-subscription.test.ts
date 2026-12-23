import { beforeEach, describe, expect, it, mock } from "bun:test";
import type { EventSubSubscriptionMetadata } from "@repo/types/eventsub";

let deleted: string[];
let created: unknown[];
let reported: string[];
let deleteError: Error | null;
/** One entry per create call; null succeeds. */
let createErrors: (Error | null)[];
let lookup: { data: unknown; error: { code: string } | null };

mock.module("@/env", () => ({ env: { TWITCH_WEBHOOK_SECRET: "test-webhook-secret" } }));
mock.module("@repo/sentry", () => ({
  reportError: (_error: unknown, context: string) => {
    reported.push(context);
  },
}));
mock.module("@repo/supabase", () => ({ supabase: {} }));
// Spread the real exports: bun shares module mocks across test files.
const realUserQueries = await import("@repo/supabase/queries/users/user");
mock.module("@repo/supabase/queries/users/user", () => ({
  ...realUserQueries,
  getTwitchIntegrationByBroadcasterId: async () => lookup,
}));
mock.module("@repo/twitch-api", () => ({
  TwitchApi: class {
    eventsub = {
      deleteSubscription: async (id: string) => {
        if (deleteError) throw deleteError;
        deleted.push(id);
      },
      createSubscription: async (options: unknown) => {
        const error = createErrors.shift();
        if (error) throw error;
        created.push(options);
      },
    };
  },
}));

const { replaceRevokedSubscription } = await import("./revoked-subscription");

const CALLBACK = "https://api.example.com/webhooks/twitch/eventsub";
const revoked = (status: EventSubSubscriptionMetadata["status"]): EventSubSubscriptionMetadata => ({
  id: "sub-1",
  type: "stream.offline",
  version: "1",
  status,
  cost: 0,
  condition: { broadcaster_user_id: "b1" },
  transport: { method: "webhook", callback: CALLBACK },
  created_at: "2026-09-20T10:00:00.000Z",
});
const noWait = [0, 0];

beforeEach(() => {
  deleted = [];
  created = [];
  reported = [];
  deleteError = null;
  createErrors = [];
  lookup = { data: { user_id: "u1" }, error: null };
});

describe("replaceRevokedSubscription", () => {
  it("subscribes again when Twitch gave up on our webhook", async () => {
    await replaceRevokedSubscription(revoked("notification_failures_exceeded"), noWait);

    expect(deleted).toEqual(["sub-1"]);
    expect(created).toEqual([
      {
        type: "stream.offline",
        version: "1",
        condition: { broadcaster_user_id: "b1" },
        transport: { method: "webhook", callback: CALLBACK, secret: "test-webhook-secret" },
      },
    ]);
  });

  it.each(["authorization_revoked", "user_removed", "version_removed"] as const)("only deletes it after %s", async (status) => {
    await replaceRevokedSubscription(revoked(status), noWait);
    expect(deleted).toEqual(["sub-1"]);
    expect(created).toEqual([]);
  });

  it("does not subscribe for an account that is gone", async () => {
    lookup = { data: null, error: { code: "PGRST116" } };
    await replaceRevokedSubscription(revoked("notification_failures_exceeded"), noWait);
    expect(created).toEqual([]);
    expect(reported).toEqual([]);
  });

  it("still subscribes again when the old one can't be deleted", async () => {
    deleteError = new Error("Helix 503");
    await replaceRevokedSubscription(revoked("notification_failures_exceeded"), noWait);
    expect(reported).toEqual(["eventsub.delete-revoked-subscription"]);
    expect(created).toHaveLength(1);
  });

  it("tries again after a failure, and reports once when it keeps failing", async () => {
    createErrors = [new Error("Helix 503"), null];
    await replaceRevokedSubscription(revoked("notification_failures_exceeded"), noWait);
    expect(created).toHaveLength(1);
    expect(reported).toEqual([]);

    createErrors = [new Error("1"), new Error("2"), new Error("3")];
    await replaceRevokedSubscription(revoked("notification_failures_exceeded"), noWait);
    expect(created).toHaveLength(1);
    expect(reported).toEqual(["eventsub.recreate-subscription"]);
  });

  it("is done when the subscription already exists again", async () => {
    createErrors = [Object.assign(new Error("conflict"), { response: { status: 409 } })];
    await replaceRevokedSubscription(revoked("notification_failures_exceeded"), noWait);
    expect(createErrors).toEqual([]);
    expect(reported).toEqual([]);
  });
});
