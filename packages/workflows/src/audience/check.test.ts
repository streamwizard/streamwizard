import { describe, expect, test } from "bun:test";
import { twitchChatMessage } from "../catalog/twitch";
import type { NeutralEventOf } from "../events/types";
import { checkAudience, type AudienceLookups } from "./check";
import { AudienceSchema } from "./schema";

const DAY = 24 * 60 * 60 * 1000;
const NOW = Date.parse("2026-12-17T20:00:00Z");
type Chat = NeutralEventOf<"stream.chat_message">;

function chat(badges: { setId: string; id: string; info?: string }[], opts: Partial<Chat["data"]> = {}): Chat {
  const sample = twitchChatMessage.sample as Chat;
  return {
    ...sample,
    data: { ...sample.data, badges: badges.map((b) => ({ info: "", ...b })), ...opts },
  };
}

function lookups(over: Partial<AudienceLookups> = {}): AudienceLookups & { calls: string[] } {
  const calls: string[] = [];
  return {
    calls,
    followedAt: async (id) => {
      calls.push(`follow:${id}`);
      return over.followedAt ? over.followedAt(id) : null;
    },
    subTier: async (id) => {
      calls.push(`tier:${id}`);
      return over.subTier ? over.subTier(id) : null;
    },
    isEditor: async (id) => {
      calls.push(`editor:${id}`);
      return over.isEditor ? over.isEditor(id) : false;
    },
  };
}

const rule = (r: Record<string, unknown>) => AudienceSchema.parse(r);

describe("checkAudience", () => {
  test("everyone passes without a lookup", async () => {
    const l = lookups();
    expect(await checkAudience(rule({}), chat([]), l, NOW)).toEqual({ allowed: true });
    expect(l.calls).toEqual([]);
  });

  test("badge roles", async () => {
    const l = lookups();
    expect((await checkAudience(rule({ roles: ["moderator"] }), chat([{ setId: "moderator", id: "1" }]), l, NOW)).allowed).toBe(true);
    expect((await checkAudience(rule({ roles: ["moderator"] }), chat([{ setId: "lead_moderator", id: "1" }]), l, NOW)).allowed).toBe(true);
    expect((await checkAudience(rule({ roles: ["lead_moderator"] }), chat([{ setId: "moderator", id: "1" }]), l, NOW)).allowed).toBe(false);
    expect((await checkAudience(rule({ roles: ["vip"] }), chat([{ setId: "vip", id: "1" }]), l, NOW)).allowed).toBe(true);
    expect((await checkAudience(rule({ roles: ["artist"] }), chat([{ setId: "artist-badge", id: "1" }]), l, NOW)).allowed).toBe(true);
    expect((await checkAudience(rule({ roles: ["vip"] }), chat([]), l, NOW)).allowed).toBe(false);
    expect(l.calls).toEqual([]);
  });

  test("the broadcaster is matched by id", async () => {
    const e = chat([]);
    const own = { ...e, data: { ...e.data, user: { ...e.data.user, id: e.broadcasterId } } };
    expect((await checkAudience(rule({ roles: ["broadcaster"] }), own, lookups(), NOW)).allowed).toBe(true);
    expect((await checkAudience(rule({ roles: ["broadcaster"] }), e, lookups(), NOW)).allowed).toBe(false);
  });

  test("subscribers: months from the badge, tier from the badge id, Helix only when the badge can't say", async () => {
    const tier3 = chat([{ setId: "subscriber", id: "3012", info: "14" }]);
    const plain = chat([{ setId: "subscriber", id: "12", info: "14" }]);
    expect((await checkAudience(rule({ roles: ["subscriber"], minSubMonths: 12 }), plain, lookups(), NOW)).allowed).toBe(true);
    expect((await checkAudience(rule({ roles: ["subscriber"], minSubMonths: 24 }), plain, lookups(), NOW)).allowed).toBe(false);

    const l = lookups();
    expect((await checkAudience(rule({ roles: ["subscriber"], minSubTier: "2" }), tier3, l, NOW)).allowed).toBe(true);
    expect(l.calls).toEqual([]);

    const l2 = lookups({ subTier: async () => "1" });
    expect((await checkAudience(rule({ roles: ["subscriber"], minSubTier: "2" }), plain, l2, NOW)).allowed).toBe(false);
    expect(l2.calls).toEqual(["tier:67890"]);

    const founder = chat([{ setId: "founder", id: "0", info: "30" }]);
    expect((await checkAudience(rule({ roles: ["subscriber"] }), founder, lookups(), NOW)).allowed).toBe(true);
  });

  test("followers with a minimum follow age", async () => {
    const followed = (days: number) => lookups({ followedAt: async () => new Date(NOW - days * DAY) });
    expect((await checkAudience(rule({ roles: ["follower"] }), chat([]), followed(0), NOW)).allowed).toBe(true);
    expect((await checkAudience(rule({ roles: ["follower"], minFollowDays: 7 }), chat([]), followed(3), NOW)).allowed).toBe(false);
    expect((await checkAudience(rule({ roles: ["follower"], minFollowDays: 7 }), chat([]), followed(8), NOW)).allowed).toBe(true);
    expect((await checkAudience(rule({ roles: ["follower"] }), chat([]), lookups(), NOW)).allowed).toBe(false);
  });

  test("badge roles are checked before a Helix lookup", async () => {
    const l = lookups();
    expect((await checkAudience(rule({ roles: ["follower", "vip"] }), chat([{ setId: "vip", id: "1" }]), l, NOW)).allowed).toBe(true);
    expect(l.calls).toEqual([]);
  });

  test("allow and block lists win over roles", async () => {
    const me = { id: "67890", login: "sampleviewer" };
    expect((await checkAudience(rule({ roles: ["moderator"], allowUsers: [me] }), chat([]), lookups(), NOW)).allowed).toBe(true);
    expect((await checkAudience(rule({ blockUsers: [me] }), chat([]), lookups(), NOW)).allowed).toBe(false);
  });

  test("shared chat from another channel is ignored unless allowed", async () => {
    const shared = chat([], { sourceBroadcasterId: "999" });
    expect((await checkAudience(rule({}), shared, lookups(), NOW)).allowed).toBe(false);
    expect((await checkAudience(rule({ allowSharedChat: true }), shared, lookups(), NOW)).allowed).toBe(true);
    const own = chat([], { sourceBroadcasterId: "12345" });
    expect((await checkAudience(rule({}), own, lookups(), NOW)).allowed).toBe(true);
  });
});
