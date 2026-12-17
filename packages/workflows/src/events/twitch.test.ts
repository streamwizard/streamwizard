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

  test("an unused type maps to null; a malformed payload throws", () => {
    expect(mapTwitchEvent({ subscriptionType: "channel.ban", event: {}, ...meta })).toBeNull();
    expect(() => mapTwitchEvent({ subscriptionType: "channel.raid", event: { viewers: "x" }, ...meta })).toThrow();
  });
});
