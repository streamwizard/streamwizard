import { describe, expect, test } from "bun:test";
import { mapTwitchEvent } from "./twitch";
import { NeutralEventSchema } from "./types";

const meta = { messageId: "msg-1", timestamp: "2026-12-17T20:00:00.123456789Z" };
const bc = { broadcaster_user_id: "100", broadcaster_user_login: "streamer", broadcaster_user_name: "Streamer" };
const viewer = { user_id: "200", user_login: "viewer", user_name: "Viewer" };

function map(subscriptionType: string, event: unknown) {
  const mapped = mapTwitchEvent({ subscriptionType, event, ...meta });
  if (mapped) expect(NeutralEventSchema.parse(mapped)).toEqual(mapped);
  return mapped;
}

describe("mapTwitchEvent", () => {
  test("raid", () => {
    const e = map("channel.raid", {
      from_broadcaster_user_id: "300",
      from_broadcaster_user_login: "raider",
      from_broadcaster_user_name: "Raider",
      to_broadcaster_user_id: "100",
      to_broadcaster_user_login: "streamer",
      to_broadcaster_user_name: "Streamer",
      viewers: 42,
    });
    expect(e).toEqual({
      type: "stream.raid",
      provider: "twitch",
      id: "msg-1",
      occurredAt: meta.timestamp,
      broadcasterId: "100",
      data: { from: { id: "300", login: "raider", name: "Raider" }, viewers: 42 },
    });
  });

  test("follow", () => {
    expect(map("channel.follow", { ...bc, ...viewer, followed_at: "x" })?.data).toEqual({
      user: { id: "200", login: "viewer", name: "Viewer" },
    });
  });

  test("new sub and resub become one event type", () => {
    expect(map("channel.subscribe", { ...bc, ...viewer, tier: "2000", is_gift: true })?.data).toMatchObject({
      tier: "2",
      isGift: true,
      isResub: false,
      months: 1,
    });
    const resub = map("channel.subscription.message", {
      ...bc,
      ...viewer,
      tier: "1000",
      message: { text: "hi", emotes: [] },
      cumulative_months: 7,
      streak_months: null,
      duration_months: 1,
    });
    expect(resub?.type).toBe("stream.subscribe");
    expect(resub?.data).toMatchObject({ isResub: true, months: 7, message: "hi" });
  });

  test("a resub message with or without emotes (Twitch sends null for none)", () => {
    const resub = { ...bc, ...viewer, tier: "1000", cumulative_months: 5, streak_months: null, duration_months: 1 };
    for (const emotes of [null, [{ begin: 0, end: 4, id: "25" }]]) {
      expect(map("channel.subscription.message", { ...resub, message: { text: "Kappa", emotes } })?.data).toMatchObject({ isResub: true, months: 5, message: "Kappa" });
    }
  });

  test("anonymous gift and cheer have no user", () => {
    const gift = map("channel.subscription.gift", {
      ...bc,
      user_id: null,
      user_login: null,
      user_name: null,
      total: 5,
      tier: "3000",
      cumulative_total: null,
      is_anonymous: true,
    });
    expect(gift?.data).toEqual({ gifter: null, tier: "3", count: 5, cumulativeTotal: null });
    const cheer = map("channel.cheer", { ...bc, ...viewer, is_anonymous: true, message: "Cheer100", bits: 100 });
    expect(cheer?.data).toEqual({ user: null, bits: 100, message: "Cheer100" });
  });

  test("a redemption with a status Twitch calls unknown still counts", () => {
    const redemption = { ...bc, ...viewer, id: "red-2", user_input: "", status: "unknown", reward: { id: "rw-1", title: "Hydrate", cost: 100, prompt: "" }, redeemed_at: "x" };
    expect(map("channel.channel_points_custom_reward_redemption.add", redemption)?.data).toMatchObject({ redemptionId: "red-2" });
  });

  test("redemption", () => {
    const e = map("channel.channel_points_custom_reward_redemption.add", {
      ...bc,
      ...viewer,
      id: "red-1",
      user_input: "hello",
      status: "unfulfilled",
      reward: { id: "rw-1", title: "Hydrate", cost: 100, prompt: "" },
      redeemed_at: "x",
    });
    expect(e?.data).toEqual({
      user: { id: "200", login: "viewer", name: "Viewer" },
      redemptionId: "red-1",
      reward: { id: "rw-1", title: "Hydrate", cost: 100 },
      input: "hello",
    });
  });

  test("chat message", () => {
    const e = map("channel.chat.message", {
      ...bc,
      chatter_user_id: "200",
      chatter_user_login: "viewer",
      chatter_user_name: "Viewer",
      message_id: "chat-1",
      message: { text: "!hype now", fragments: [] },
      color: "",
      badges: [{ set_id: "moderator", id: "1", info: "" }],
      message_type: "text",
    });
    expect(e?.data).toEqual({
      user: { id: "200", login: "viewer", name: "Viewer" },
      messageId: "chat-1",
      text: "!hype now",
      command: "!hype",
      args: "now",
      badges: [{ setId: "moderator", id: "1", info: "" }],
      isReply: false,
      sourceBroadcasterId: null,
    });
  });

  test("a chat message is what the person typed, without what Twitch puts around a reply or /me", () => {
    const said = (text: string, isReply = false) => {
      const parent = { parent_message_id: "p", parent_message_body: "Hi", parent_user_id: "1", parent_user_name: "StreamWizard", parent_user_login: "streamwizard" };
      const thread = { thread_message_id: "p", thread_user_id: "1", thread_user_name: "StreamWizard", thread_user_login: "streamwizard" };
      const reply = isReply ? { ...parent, ...thread } : null;
      const e = map("channel.chat.message", { ...bc, chatter_user_id: "200", chatter_user_login: "viewer", chatter_user_name: "Viewer", message_id: "c", message: { text, fragments: [] }, color: "", badges: [], message_type: "text", reply });
      const { text: typed, command, args } = e?.data as { text: string; command: string; args: string };
      return [typed, command, args];
    };
    expect(said("@StreamWizard !so alex", true)).toEqual(["!so alex", "!so", "alex"]);
    expect(said("@StreamWizard  !so alex", true)[1]).toBe("!so");
    expect(said("\u0001ACTION !so alex\u0001")).toEqual(["!so alex", "!so", "alex"]);
    expect(said("\u0001ACTION @StreamWizard !so alex\u0001", true)).toEqual(["!so alex", "!so", "alex"]);
    // Only the name Twitch put there goes.
    expect(said("@StreamWizard @alex hi", true)[0]).toBe("@alex hi");
    expect(said("@StreamWizardFan !so", true)[0]).toBe("@StreamWizardFan !so");
    // Typed by hand, so not a reply.
    expect(said("@StreamWizard !so alex")).toEqual(["@StreamWizard !so alex", "", ""]);
  });

  test("an unused type maps to null; a malformed payload throws", () => {
    expect(mapTwitchEvent({ subscriptionType: "channel.ban", event: {}, ...meta })).toBeNull();
    expect(() => mapTwitchEvent({ subscriptionType: "channel.raid", event: { viewers: "x" }, ...meta })).toThrow();
  });

  test("AutoMod hold, for AutoMod and for a blocked term", () => {
    const held = { ...bc, ...viewer, message_id: "held-1", message: { text: "bad word", fragments: [] }, held_at: "x" };
    expect(map("automod.message.hold", { ...held, reason: "automod", automod: { category: "swearing", level: 3, boundaries: [] }, blocked_term: null })?.data).toEqual({
      user: { id: "200", login: "viewer", name: "Viewer" },
      messageId: "held-1",
      text: "bad word",
      reason: "automod",
      category: "swearing",
      level: 3,
    });
    const term = map("automod.message.hold", { ...held, reason: "blocked_term", automod: null, blocked_term: { terms_found: [] } });
    expect(term?.data).toMatchObject({ reason: "blocked_term", category: "", level: 0 });
  });

  test("AutoMod hold of a message with an emote and a cheer", () => {
    const fragments = [
      { type: "text", text: "bad ", cheermote: null, emote: null },
      { type: "emote", text: "Kappa", cheermote: null, emote: { id: "25", emote_set_id: "0" } },
      { type: "cheermote", text: "Cheer100", cheermote: { prefix: "Cheer", bits: 100, tier: 100 }, emote: null },
    ];
    const held = { ...bc, ...viewer, message_id: "held-1", message: { text: "bad Kappa Cheer100", fragments }, held_at: "x" };
    const e = map("automod.message.hold", { ...held, reason: "automod", automod: { category: "swearing", level: 1, boundaries: [{ start_pos: 0, end_pos: 2 }] }, blocked_term: null });
    expect(e?.data).toMatchObject({ messageId: "held-1", text: "bad Kappa Cheer100" });
  });

  test("unban request", () => {
    expect(map("channel.unban_request.create", { ...bc, ...viewer, id: "req-1", text: "sorry", created_at: "x" })?.data).toEqual({
      user: { id: "200", login: "viewer", name: "Viewer" },
      requestId: "req-1",
      text: "sorry",
    });
  });

  test("hype train begin and end", () => {
    const train = { ...bc, id: "t", total: 700, top_contributions: [], shared_train_participants: null, level: 2, started_at: "x", is_shared_train: false, type: "regular" };
    expect(map("channel.hype_train.begin", { ...train, progress: 100, goal: 1800, expires_at: "x" })?.data).toEqual({ level: 2, total: 700, progress: 100, goal: 1800, kind: "regular", shared: false, recordLevel: 0 });
    expect(map("channel.hype_train.end", { ...train, ended_at: "x", cooldown_ends_at: "x" })?.data).toEqual({ level: 2, total: 700, kind: "regular", shared: false });
  });
});
