import { describe, expect, test } from "bun:test";
import { discordCreatePoll, discordEndPoll } from "@repo/workflows/catalog/discord-polls";
import { ctx } from "../twitch/test-kit";
import type { StepContext, StepServices } from "../types";
import { createPollHandler, endPollHandler } from "./polls";
import { CHAT, discordServices, fakeDiscord, FORUM, MINE, THEIR_CHAT, THEIRS, VIP } from "./test-kit";

const discord = fakeDiscord();
const FIRST = "900000000000000001";
const scope = { event: { game: "Hades", none: "", long: "a".repeat(400) }, steps: { poll: { messageId: FIRST } } };
const answers = [{ text: "Yes", emoji: "🔥" }, { text: "No", emoji: "<:nope:123456789012345678>" }, { text: "Maybe" }];

const start = (services: StepServices, config: object = {}, over: Partial<StepContext> = {}) =>
  createPollHandler.run({ config: discordCreatePoll.config.parse({ channelId: CHAT, question: "More {{ event.game }}?", answers, ...config }), scope, ctx: { ...ctx, ...over }, services });
const end = (services: StepServices, over: Partial<StepContext> = {}) =>
  endPollHandler.run({ config: discordEndPoll.config.parse({ messageId: "{{ steps.poll.messageId }}" }), scope, ctx: { ...ctx, ...over }, services });

describe("Start a Discord poll", () => {
  test("posts it with its answers, emoji and time, and remembers it as this workflow's", async () => {
    const { services, rows } = discordServices();
    expect(await start(services, { hours: 48, multiple: true })).toEqual({
      ok: true,
      message: "Started the poll in #channel-01",
      outputs: { messageId: FIRST, url: `https://discord.com/channels/${MINE}/${CHAT}/${FIRST}` },
    });
    expect(discord.changes).toHaveLength(1);
    expect(discord.changes[0]?.body).toEqual({
      poll: {
        question: { text: "More Hades?" },
        answers: [
          { poll_media: { text: "Yes", emoji: { name: "🔥" } } },
          { poll_media: { text: "No", emoji: { id: "123456789012345678", name: "nope" } } },
          { poll_media: { text: "Maybe" } },
        ],
        duration: 48,
        allow_multiselect: true,
      },
      allowed_mentions: { parse: [] },
      nonce: expect.any(String),
      enforce_nonce: true,
    });
    expect(rows.messages).toMatchObject([{ messageId: FIRST, workflowId: ctx.workflowId }]);
  });

  test("a lost answer makes one poll, also when the step runs again", async () => {
    discord.loseNextAnswer();
    const { services } = discordServices();
    await expect(start(services)).rejects.toMatchObject({ retryable: true });
    expect(await start(services)).toMatchObject({ ok: true, outputs: { messageId: FIRST } });
    expect(discord.state.messages).toHaveLength(1);
  });

  test("the ping goes above it; a test says so in the question and pings nobody", async () => {
    discord.state.channelPermissions = String(1n << 17n);
    await start(discordServices().services, { ping: VIP });
    expect(discord.changes[0]?.body).toMatchObject({ content: `<@&${VIP}>`, allowed_mentions: { parse: [], roles: [VIP] } });
    await start(discordServices().services, { ping: VIP }, { test: true, idempotencyKey: "a test" });
    expect(discord.changes[1]?.body).toMatchObject({ poll: { question: { text: "[test] More Hades?" } }, allowed_mentions: { parse: [] } });
    expect(discord.changes[1]?.body).not.toHaveProperty("content");
  });

  test("a question that got too long is cut, and one with nothing left isn't asked", async () => {
    const { services } = discordServices();
    await start(services, { question: "{{ event.long }}" });
    expect((discord.changes[0]?.body.poll as { question: { text: string } }).question.text.length).toBeLessThanOrEqual(300);
    expect(await start(services, { question: "{{ event.none }}" }, { test: true })).toEqual({ skip: "There was no question to ask." });
    expect(discord.changes).toHaveLength(1);
  });

  test("not in another streamer's server or a forum", async () => {
    const { services } = discordServices({ servers: { [ctx.userId]: [MINE], other: [THEIRS] } });
    for (const channelId of [THEIR_CHAT, FORUM]) await expect(start(services, { channelId })).rejects.toMatchObject({ retryable: false });
    expect(discord.changes).toEqual([]);
  });

  test("says which permission is missing, and what to check when Discord refuses it", async () => {
    const { services } = discordServices();
    discord.refuseNext(403, 50013);
    await expect(start(services)).rejects.toMatchObject({ userMessage: expect.stringContaining("Create Polls") });
    discord.refuseNext(400, 50035);
    await expect(start(services)).rejects.toMatchObject({ userMessage: expect.stringContaining("emoji") });
  });
});

describe("End the Discord poll now", () => {
  const NO_POLL = { skip: "There's no poll of this workflow to end: it was deleted, or it was never started." };

  test("ends the poll of this workflow, and once more is fine", async () => {
    const { services } = discordServices();
    await start(services);
    expect(await end(services)).toEqual({ ok: true, message: "Ended the poll" });
    expect(discord.changes[1]).toMatchObject({ method: "POST", path: `/channels/${CHAT}/polls/${FIRST}/expire` });
    expect(await end(services)).toEqual({ ok: true, message: "Ended the poll" });
  });

  test("never one of another workflow, and one that is deleted is skipped", async () => {
    const { services, rows } = discordServices();
    await start(services);
    expect(await end(services, { workflowId: "another" })).toEqual(NO_POLL);
    expect(discord.state.endedPolls).toEqual([]);
    discord.state.messages = [];
    expect(await end(services)).toEqual(NO_POLL);
    expect(rows.messages).toEqual([]);
  });
});
