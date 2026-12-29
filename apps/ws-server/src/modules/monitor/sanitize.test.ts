import { describe, expect, test } from "bun:test";
import { sanitizePayload } from "./sanitize";

// The admin monitor shows a copy of every message. People's names are masked
// and what they wrote is hidden; the rest stays readable, or it's no use.

const viewer = { id: "67890", login: "sampleviewer", name: "SampleViewer" };
const masked = { id: "67890", login: "s***", name: "S***" };

function testMessage(type: string, data: unknown) {
  const event = { type, provider: "twitch", id: "try_it-1", broadcasterId: "12345", occurredAt: "2026-12-21T20:00:00.000Z", data };
  return { workflowId: "11111111-1111-4111-8111-111111111111", event, source: "replay" };
}

describe("workflow messages", () => {
  test("a chat command: the chatter is masked, everything they typed is hidden", () => {
    const chat = { user: viewer, messageId: "m1", text: "!so SomeFriend", command: "!so", args: "SomeFriend", badges: [], isReply: false, sourceBroadcasterId: null };
    expect(sanitizePayload(testMessage("stream.chat_message", chat))).toEqual(
      testMessage("stream.chat_message", { ...chat, user: masked, text: "[redacted]", command: "[redacted]", args: "[redacted]" }),
    );
  });

  test("the raider and the gifter are masked too, an anonymous gifter stays null", () => {
    expect(sanitizePayload(testMessage("stream.raid", { from: viewer, viewers: 42 }))).toEqual(testMessage("stream.raid", { from: masked, viewers: 42 }));
    const gift = { tier: "1", count: 5, cumulativeTotal: 25 };
    expect(sanitizePayload(testMessage("stream.gift_sub", { gifter: viewer, ...gift }))).toEqual(testMessage("stream.gift_sub", { gifter: masked, ...gift }));
    expect(sanitizePayload(testMessage("stream.gift_sub", { gifter: null, ...gift }))).toEqual(testMessage("stream.gift_sub", { gifter: null, ...gift }));
  });

  test("an overlay command keeps its own command and clip title, not the caption, whose clip it is or its signed address", () => {
    const clip = { id: "Slug", title: "Best moment", broadcasterName: "SampleViewer", durationSeconds: 20 };
    const play = { itemId: "item", runId: "run", seq: 2, test: false, maxDurationMs: 20_000, command: "play_clip", clip, caption: "Thanks SampleViewer!" };
    const signed = { ...play, clip: { ...clip, downloadUrl: "https://clips.example/a.mp4?Signature=x" } };
    expect(sanitizePayload(signed)).toEqual({ ...play, clip: { ...clip, broadcasterName: "S***" }, caption: "[redacted]" });
  });
});

describe("other messages", () => {
  test("the name of an emote or a product stays readable", () => {
    const emote = { id: "e1", name: "KEKW", provider: "7tv", url_1x: "https://cdn.example/1x" };
    const product = { name: "Big sword", sku: "sword", bits: 100, in_development: false };
    expect(sanitizePayload({ third_party_emotes: { KEKW: emote }, product })).toEqual({ third_party_emotes: { KEKW: emote }, product });
  });

  test("raw Twitch fields are masked as before", () => {
    expect(sanitizePayload({ user_id: "1", user_name: "Viewer", user_login: "viewer", message: { text: "hi" }, bits: 5, token: "x" })).toEqual({
      user_id: "1",
      user_name: "V***",
      user_login: "v***",
      message: "[redacted]",
      bits: 5,
    });
  });

  test("who was timed out or banned is masked, how long it lasts stays readable", () => {
    expect(sanitizePayload({ target_user_id: "1", target_user_name: "Viewer", target_user_login: "viewer", duration_seconds: 600 })).toEqual({
      target_user_id: "1",
      target_user_name: "V***",
      target_user_login: "v***",
      duration_seconds: 600,
    });
  });

  test.each([
    "broadcaster",
    "from_user",
    "gifter_user",
    "guest_user",
    "host_broadcaster_user",
    "owner_broadcaster_user",
    "parent_user",
    "recipient_user",
    "requester_user",
    "source_broadcaster_user",
    "thread_user",
    "to_user",
  ])("the name and login of %s are masked, an empty one stays null", (person) => {
    const [name, login] = [`${person}_name`, `${person}_login`];
    expect(sanitizePayload({ event: { [name]: "Viewer", [login]: "viewer" } })).toEqual({ event: { [name]: "V***", [login]: "v***" } });
    expect(sanitizePayload({ [name]: null, [login]: null })).toEqual({ [name]: null, [login]: null });
  });

  test("the name of a category or a charity stays readable", () => {
    const names = { category_name: "Just Chatting", charity_name: "Sample Charity" };
    expect(sanitizePayload(names)).toEqual(names);
  });
});
