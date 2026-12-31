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

  test("a command of the bot: every word they typed is hidden, and their name on either platform is masked", () => {
    const words = { command: "hype", text: "let's go team", firstWord: "let's", secondWord: "go", afterSecondWord: "team" };
    const hidden = Object.fromEntries(Object.keys(words).map((key) => [key, "[redacted]"]));
    const used = { workflowId: "w1", platform: "twitch", ...words, name: "SampleViewer", user: viewer, messageId: "m1", member: null, channel: null, server: null };
    expect(sanitizePayload(testMessage("command.used", used))).toEqual(testMessage("command.used", { ...used, ...hidden, name: "S***", user: masked }));
  });

  test("a Discord member is masked, also when the bot knew only their name; the server, channel and roles stay readable", () => {
    const place = { server: { id: "1", name: "My server" }, channel: { id: "3", name: "general" } };
    const member = { id: "2", name: "SampleMember", roles: [{ id: "4", name: "VIP" }], joinedAt: "2026-11-22T20:00:00.000Z", isBoosting: false };
    expect(sanitizePayload(testMessage("discord.button_clicked", { ...place, member, button: "join" }))).toEqual(
      testMessage("discord.button_clicked", { ...place, member: { ...member, name: "S***" }, button: "join" }),
    );
    expect(sanitizePayload(testMessage("discord.member_left", { ...place, member: { id: "2", name: "SampleMember" } }))).toEqual(
      testMessage("discord.member_left", { ...place, member: { id: "2", name: "S***" } }),
    );
  });

  test("whose turn it is in the queue is masked, how many there are stays readable", () => {
    const turn = { names: "Anna and Ben", mentions: "@Anna and @Ben", gameNames: "AnnaPlays and Ben", count: 2, waiting: 10 };
    expect(sanitizePayload(testMessage("queue.turn", turn))).toEqual(testMessage("queue.turn", { ...turn, names: "A***", mentions: "@***", gameNames: "A***" }));
    expect(sanitizePayload({ open: true, playing: ["Anna"], next: ["Ben", "Cem"], waiting: 2 })).toEqual({ open: true, playing: ["A***"], next: ["B***", "C***"], waiting: 2 });
  });

  test("why a run failed is hidden: it can repeat what a viewer typed", () => {
    const end = { kind: "finished", runId: "r1", workflowId: "w1", test: false, status: "failed" };
    expect(sanitizePayload({ ...end, error: '"How much" needs a number, and "hello" isn\'t one.' })).toEqual({ ...end, error: "[redacted]" });
    expect(sanitizePayload({ ...end, error: null })).toEqual({ ...end, error: null });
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

  test("what a viewer typed is hidden wherever Twitch puts it", () => {
    expect(sanitizePayload({ user_name: "Viewer", user_input: "the blue one", reward: { title: "Pick a color", prompt: "Which one?" } })).toEqual({
      user_name: "V***",
      user_input: "[redacted]",
      reward: { title: "Pick a color", prompt: "Which one?" },
    });
    expect(sanitizePayload({ reply: { parent_user_name: "Viewer", parent_message_id: "m1", parent_message_body: "their message" } })).toEqual({
      reply: { parent_user_name: "V***", parent_message_id: "m1", parent_message_body: "[redacted]" },
    });
    expect(sanitizePayload({ notice_type: "sub", system_message: "Viewer subscribed at Tier 1." })).toEqual({ notice_type: "sub", system_message: "[redacted]" });
  });

  test("the reason of a ban is hidden, that of the auto switcher stays readable", () => {
    expect(sanitizePayload({ user_name: "Viewer", reason: "kept asking", is_permanent: true })).toEqual({ user_name: "V***", reason: "[redacted]", is_permanent: true });
    expect(sanitizePayload({ mode: "auto", reason: "low_bitrate" })).toEqual({ mode: "auto", reason: "low_bitrate" });
  });

  test("the viewer of a saved value is masked, the value stays readable", () => {
    const saved = { key: "points", viewerId: "1", value: 3, exists: true };
    expect(sanitizePayload({ ...saved, viewerName: "Viewer" })).toEqual({ ...saved, viewerName: "V***" });
    expect(sanitizePayload({ ...saved, viewerName: null })).toEqual({ ...saved, viewerName: null });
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
