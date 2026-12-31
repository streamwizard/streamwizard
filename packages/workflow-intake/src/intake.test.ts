import { describe, expect, test } from "bun:test";
import { memberJoined } from "@repo/workflows/events/discord";
import type { EventJob } from "@repo/workflows/queues";
import { sentChatKey } from "@repo/workflows/sent-chat";
import { createWorkflowIntake } from "./intake";

const raid = {
  from_broadcaster_user_id: "300",
  from_broadcaster_user_login: "raider",
  from_broadcaster_user_name: "Raider",
  to_broadcaster_user_id: "100",
  to_broadcaster_user_login: "streamer",
  to_broadcaster_user_name: "Streamer",
  viewers: 7,
};
/** "Hi there" in the streamer's chat. */
const chat = (chatterId: string, messageId: string) => ({
  broadcaster_user_id: "100",
  broadcaster_user_login: "streamer",
  broadcaster_user_name: "Streamer",
  chatter_user_id: chatterId,
  chatter_user_login: "someone",
  chatter_user_name: "Someone",
  message_id: messageId,
  message: { text: "Hi there", fragments: [{ type: "text", text: "Hi there", cheermote: null, emote: null, mention: null }] },
  color: "",
  badges: [],
  message_type: "text",
  cheer: null,
  reply: null,
  channel_points_custom_reward_id: null,
});
const USER = "33333333-3333-4333-8333-333333333333";

function harness(types: string[], userId: string | null = USER) {
  const queued: { job: EventJob; jobId: string }[] = [];
  const remembered: [string, string][] = [];
  const intake = createWorkflowIntake({
    resolveUserId: async () => userId,
    activeEventTypes: async () => types,
    queue: async (job, jobId) => void queued.push({ job, jobId }),
    botUserId: "999",
    rememberSentChat: (key, messageId) => void remembered.push([key, messageId]),
  });
  const send = (subscriptionType: string, event: unknown = raid) =>
    intake.handleTwitch({ subscriptionType, messageId: "m-1", timestamp: "2026-12-17T20:00:00Z", broadcasterId: "100", event });
  return { send, queued, remembered, intake };
}

describe("workflow intake", () => {
  test("queues an event a workflow listens to, with the dedupe job id", async () => {
    const h = harness(["stream.raid"]);
    expect(await h.send("channel.raid")).toBe(true);
    expect(h.queued[0]).toMatchObject({ jobId: "evt_twitch_m-1", job: { userId: USER, chainDepth: 0, test: false, event: { type: "stream.raid" } } });
  });

  test("skips events nobody listens to, unknown users and non-trigger types", async () => {
    expect(await harness(["stream.follow"]).send("channel.raid")).toBe(false);
    expect(await harness(["stream.raid"], null).send("channel.raid")).toBe(false);
    expect(await harness(["stream.raid"]).send("channel.update", {})).toBe(false);
  });

  test("chat from the bot or the streamer is remembered, also when no workflow listens to chat", async () => {
    const h = harness(["stream.raid"]);
    await h.send("channel.chat.message", chat("999", "bot-1"));
    await h.send("channel.chat.message", chat("100", "own-1"));
    await h.send("channel.chat.message", chat("555", "viewer-1"));
    // Said in the other channel of a shared chat.
    await h.send("channel.chat.message", { ...chat("999", "bot-2"), source_broadcaster_user_id: "200" });
    expect(h.remembered).toEqual([
      [sentChatKey("100", "999", "Hi there"), "bot-1"],
      [sentChatKey("100", "100", "Hi there"), "own-1"],
    ]);
    expect(h.queued).toEqual([]);
  });

  test("a reply or /me the streamer types isn't taken for a message we sent", async () => {
    const h = harness(["stream.raid"]);
    const reply = { parent_message_id: "p", parent_message_body: "?", parent_user_id: "1", parent_user_name: "Alex", parent_user_login: "alex", thread_message_id: "p", thread_user_id: "1", thread_user_name: "Alex", thread_user_login: "alex" };
    await h.send("channel.chat.message", { ...chat("100", "own-1"), message: { text: "@Alex Hi there", fragments: [] }, reply });
    await h.send("channel.chat.message", { ...chat("100", "own-2"), message: { text: "\u0001ACTION Hi there\u0001", fragments: [] } });
    expect(h.remembered.map(([key]) => key)).not.toContain(sentChatKey("100", "100", "Hi there"));
  });

  test("a malformed payload throws instead of starting a run with half the data", async () => {
    await expect(harness(["stream.raid"]).send("channel.raid", { viewers: "lots" })).rejects.toThrow();
  });

  test("a neutral event from rest-api is queued for its channel's owner when a workflow listens", async () => {
    const online = {
      type: "stream.online" as const,
      provider: "twitch" as const,
      id: "online-s1",
      broadcasterId: "100",
      occurredAt: "2026-12-17T20:00:00Z",
      data: { streamId: "s1", title: "Hi", category: "Just Chatting", startedAt: "2026-12-17T20:00:00Z" },
    };
    // Whose channel it is comes with the event, so nothing looks it up again.
    const listening = harness(["stream.online"], null);
    expect(await listening.intake.submit(USER, online)).toBe(true);
    expect(listening.queued[0]?.job).toMatchObject({ userId: USER, event: { type: "stream.online" } });
    expect(await harness(["stream.raid"]).intake.submit(USER, online)).toBe(false);
  });

  test("an event from the Discord bot goes the same way, with an id that is the same when it comes twice", async () => {
    const joined = memberJoined({
      broadcasterId: "100",
      server: { id: "100000000000000001", name: "Server" },
      member: { id: "200000000000000002", name: "Member" },
      at: new Date("2026-12-24T20:00:00Z"),
    });
    const h = harness(["discord.member_joined"], null);
    expect(await h.intake.submit(USER, joined)).toBe(true);
    expect(h.queued[0]).toMatchObject({ jobId: `evt_discord_${joined.id}`, job: { userId: USER, chainDepth: 0, event: { provider: "discord", broadcasterId: "100" } } });
    expect(await harness(["discord.role_gained"]).intake.submit(USER, joined)).toBe(false);
  });
});
