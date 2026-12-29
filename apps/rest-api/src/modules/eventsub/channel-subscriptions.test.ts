import { beforeEach, describe, expect, it, mock } from "bun:test";
import { buildNeededEventSubscriptions } from "@repo/twitch-eventsub/subscriptions";

const CALLBACK = "https://api.example.com/webhooks/twitch/eventsub";
const CONDUIT = "conduit-1";
type Sub = { id: string; type: string; version: string; status: string; channel: string; transport: Record<string, unknown> };

/** What Twitch has. */
let subs: Sub[];
let created: { channel: string; type: string; secret?: unknown }[];
let channels: { user_id: string; twitch_user_id: string; twitch_scopes: string[] | null }[];
let deletedMeanwhile: Set<string>;
let banned: Set<string>;
let readFails: Set<string>;
/** Status Twitch refuses a type with. */
let refuse: Record<string, number>;
let reported: [string, unknown][];

mock.module("@/env", () => ({ env: { TWITCH_WEBHOOK_SECRET: "test-webhook-secret", STREAMWIZARD_API_URL: "https://api.example.com" } }));
mock.module("@repo/sentry", () => ({ reportError: (_error: unknown, context: string, extra: unknown) => void reported.push([context, extra]) }));
mock.module("@repo/supabase", () => ({ supabase: {} }));
const realScopes = { ...(await import("@repo/supabase/queries/twitch/scopes")) };
mock.module("@repo/supabase/queries/twitch/scopes", () => ({ ...realScopes, listConnectedTwitchChannels: async () => channels }));
const realBans = { ...(await import("@repo/supabase/queries/users/banned-accounts")) };
mock.module("@repo/supabase/queries/users/banned-accounts", () => ({ ...realBans, listBannedUserIds: async () => banned }));
const realUsers = { ...(await import("@repo/supabase/queries/users/user")) };
mock.module("@repo/supabase/queries/users/user", () => ({
  ...realUsers,
  getTwitchIntegrationByBroadcasterId: async (_client: unknown, id: string) => ({
    data: deletedMeanwhile.has(id) ? null : { user_id: `user-${id}` },
    error: null,
  }),
}));
mock.module("@repo/twitch-api", () => ({
  TwitchApi: class {
    eventsub = {
      getSubscriptions: async (channel: string) => {
        if (readFails.has(channel)) throw new Error("Helix 503");
        return { data: subs.filter((sub) => sub.channel === channel) };
      },
      deleteSubscription: async (id: string) => {
        subs = subs.filter((sub) => sub.id !== id);
      },
      createSubscription: async (options: { type: string; condition: Record<string, string>; transport: { secret?: string } }) => {
        const status = refuse[options.type];
        if (status) throw Object.assign(new Error(`Helix ${status}`), { response: { status } });
        const channel = options.condition.broadcaster_user_id ?? options.condition.to_broadcaster_user_id!;
        created.push({ channel, type: options.type, secret: options.transport.secret });
      },
    };
  },
}));

const { completeChannelSubscriptions } = await import("./channel-subscriptions");

const complete = (id: string): Sub[] =>
  buildNeededEventSubscriptions({ twitchUserId: id, grantedScopes: [], conduitId: CONDUIT, webhook: { callback: CALLBACK } }).map(
    ({ type, version, transport }, n) => ({ id: `${id}-${n}`, type, version, status: "enabled", channel: id, transport }),
  );
const without = (type: string) => subs.filter((sub) => sub.type !== type);
const check = (signal = new AbortController().signal) => completeChannelSubscriptions(CONDUIT, CALLBACK, signal);

beforeEach(() => {
  channels = ["a", "b"].map((id) => ({ user_id: `user-${id}`, twitch_user_id: id, twitch_scopes: [] }));
  subs = [...complete("a"), ...complete("b")];
  created = [];
  deletedMeanwhile = new Set();
  banned = new Set();
  readFails = new Set();
  refuse = {};
  reported = [];
});

describe("completeChannelSubscriptions", () => {
  it("does nothing while every channel has them all", async () => {
    expect(await check()).toEqual({ created: 0, failed: 0 });
    expect(created).toEqual([]);
  });

  it("creates what a channel misses, for that channel only", async () => {
    subs = subs.filter((sub) => !(sub.channel === "b" && ["stream.offline", "channel.raid"].includes(sub.type)));
    expect(await check()).toEqual({ created: 2, failed: 0 });
    expect(created).toEqual([
      { channel: "b", type: "stream.offline", secret: "test-webhook-secret" },
      { channel: "b", type: "channel.raid", secret: undefined },
    ]);
  });

  it("replaces a dead one", async () => {
    const dead = subs.find((sub) => sub.channel === "a" && sub.type === "stream.online")!;
    dead.status = "notification_failures_exceeded";
    expect(await check()).toEqual({ created: 1, failed: 0 });
    expect(subs.map((sub) => sub.id)).not.toContain(dead.id);
  });

  it.each([
    ["banned", () => banned.add("user-a")],
    ["deleted since the list was read", () => deletedMeanwhile.add("a")],
  ])("leaves an account alone that is %s", async (_why, set) => {
    subs = subs.filter((sub) => sub.channel !== "a");
    set();
    expect(await check()).toEqual({ created: 0, failed: 0 });
  });

  it("isn't stopped by a permission that is gone, or by one that somebody else just created", async () => {
    subs = without("channel.follow").filter((sub) => sub.type !== "channel.raid" && sub.type !== "channel.cheer");
    refuse = { "channel.follow": 403, "channel.raid": 409 };
    expect(await check()).toEqual({ created: 2, failed: 0 });
    expect(reported).toEqual([]);
  });

  it("goes on after a channel that failed, and reports once", async () => {
    channels.push({ user_id: "user-c", twitch_user_id: "c", twitch_scopes: [] });
    readFails = new Set(["a", "b"]);
    const { created: made, failed } = await check();
    expect(made).toBe(complete("c").length);
    expect(failed).toBe(2);
    expect(reported).toEqual([["channel-subscriptions: channel", { failed: 2 }]]);
  });

  it("stops between channels at a shutdown", async () => {
    subs = [];
    expect(await check(AbortSignal.abort())).toEqual({ created: 0, failed: 0 });
  });
});
