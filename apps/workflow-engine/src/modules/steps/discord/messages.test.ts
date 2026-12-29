import { afterEach, describe, expect, setSystemTime, test } from "bun:test";
import { discordDeleteMessage, discordEditMessage, discordPinMessage, discordSendMessage } from "@repo/workflows/catalog/discord-messages";
import { ctx, servicesWith } from "../twitch/test-kit";
import type { StepContext, StepServices } from "../types";
import { deleteDiscordMessageHandler, editMessageHandler, pinMessageHandler, sendMessageHandler } from "./messages";
import { CHAT, discordServices, fakeDiscord, FORUM, MINE, NEWS, THEIR_CHAT, THEIRS, VIEWER, VIP } from "./test-kit";

const discord = fakeDiscord();
afterEach(() => void setSystemTime());
const scope = { event: { member: { id: VIEWER, name: "Sam" }, channel: { id: NEWS }, said: "@everyone hi" }, steps: { sent: { messageId: "900000000000000001" }, none: { messageId: null } } };

const send = (services: StepServices, config: object, over: Partial<StepContext> = {}) =>
  sendMessageHandler.run({ config: discordSendMessage.config.parse({ channelId: CHAT, text: "Hi {{ event.member.name }}", ...config }), scope, ctx: { ...ctx, ...over }, services });
const edit = (services: StepServices, config: object, over: Partial<StepContext> = {}) =>
  editMessageHandler.run({ config: discordEditMessage.config.parse({ messageId: "{{ steps.sent.messageId }}", text: "New", ...config }), scope, ctx: { ...ctx, ...over }, services });
const remove = (services: StepServices, over: Partial<StepContext> = {}) =>
  deleteDiscordMessageHandler.run({ config: discordDeleteMessage.config.parse({ messageId: "{{ steps.sent.messageId }}" }), scope, ctx: { ...ctx, ...over }, services });
const pin = (services: StepServices, over: Partial<StepContext> = {}) =>
  pinMessageHandler.run({ config: discordPinMessage.config.parse({ messageId: "{{ steps.sent.messageId }}" }), scope, ctx: { ...ctx, ...over }, services });

describe("Send a Discord message", () => {
  test("posts it, pings nobody and remembers it as this workflow's", async () => {
    const { services, rows } = discordServices();
    expect(await send(services, { text: "{{ event.said }}" })).toEqual({
      ok: true,
      message: "Posted in #channel-01",
      outputs: { messageId: "900000000000000001", url: `https://discord.com/channels/${MINE}/${CHAT}/900000000000000001` },
    });
    expect(discord.changes).toHaveLength(1);
    expect(discord.changes[0]?.body).toMatchObject({ content: "@\u200beveryone hi", allowed_mentions: { parse: [] }, enforce_nonce: true, nonce: expect.any(String) });
    expect(rows.messages).toEqual([{ guildId: MINE, channelId: CHAT, messageId: "900000000000000001", workflowId: ctx.workflowId, userId: ctx.userId }]);
  });

  test("the picked ping goes above it, and only that one", async () => {
    discord.state.channelPermissions = String(1n << 17n);
    const { services } = discordServices();
    await send(services, { ping: VIP, text: "{{ event.said }}" });
    expect(discord.changes[0]?.body).toMatchObject({ content: `<@&${VIP}>\n@\u200beveryone hi`, allowed_mentions: { parse: [], roles: [VIP] } });
  });

  test("a ping that can't work is left out, and the history says why", async () => {
    const { services } = discordServices();
    expect(await send(services, { ping: "everyone" })).toMatchObject({ ok: true, message: expect.stringContaining("without the ping: the StreamWizard bot needs Mention Everyone") });
    expect(discord.changes[0]?.body).toMatchObject({ content: "Hi Sam", allowed_mentions: { parse: [] } });
  });

  test("a test run says so and pings nobody", async () => {
    discord.state.channelPermissions = String(1n << 17n);
    const { services } = discordServices();
    await send(services, { ping: "everyone" }, { test: true });
    expect(discord.changes[0]?.body).toMatchObject({ content: "[test] Hi Sam", allowed_mentions: { parse: [] } });
  });

  test("a channel from the event or an earlier step works too; an empty one skips", async () => {
    const { services } = discordServices();
    expect(await send(services, { channelId: "{{ event.channel.id }}" })).toMatchObject({ ok: true });
    expect(discord.changes[0]?.path).toBe(`/channels/${NEWS}/messages`);
    expect(await send(services, { channelId: "{{ steps.none.messageId }}" })).toEqual({ skip: "There was no Discord channel to post in." });
  });

  test("goes to the servers that follow an announcement channel, only when that is on and never in a test", async () => {
    const { services } = discordServices();
    const next = (n: number, over: Partial<StepContext> = {}) => ({ idempotencyKey: `run:${n}`, ...over });
    await send(services, { channelId: NEWS }, next(1));
    await send(services, { channelId: CHAT, sendToFollowers: true }, next(2));
    await send(services, { channelId: NEWS, sendToFollowers: true }, next(3, { test: true }));
    expect(discord.state.published).toEqual([]);
    expect(await send(services, { channelId: NEWS, sendToFollowers: true }, next(4))).toMatchObject({ ok: true });
    expect(discord.state.published).toEqual(["900000000000000004"]);
  });

  test("a full hour doesn't fail the step or post it again", async () => {
    const { services } = discordServices();
    discord.state.hourIsFull = true;
    expect(await send(services, { channelId: NEWS, sendToFollowers: true })).toMatchObject({ ok: true, message: "Posted in #channel-02" });
    expect([discord.state.messages.length, discord.state.published]).toEqual([1, []]);
  });

  test("nothing is posted in another streamer's server or a forum", async () => {
    const { services, rows } = discordServices({ servers: { [ctx.userId]: [MINE], other: [THEIRS] } });
    for (const channelId of [THEIR_CHAT, FORUM]) await expect(send(services, { channelId })).rejects.toMatchObject({ retryable: false });
    expect(discord.changes).toEqual([]);
    expect(rows.messages).toEqual([]);
  });

  test("a lost answer posts it once, also when the step runs again", async () => {
    discord.loseNextAnswer();
    const { services, rows } = discordServices();
    await expect(send(services, {})).rejects.toMatchObject({ retryable: true, userMessage: "Discord didn't answer, so posting the message may not have worked." });
    expect(await send(services, {})).toMatchObject({ ok: true, outputs: { messageId: "900000000000000001" } });
    expect(discord.state.messages).toHaveLength(1);
    expect(rows.messages).toHaveLength(1);
  });

  test("a lost answer from longer ago isn't posted again", async () => {
    const { services } = discordServices();
    await services.lostAnswers.save(ctx.idempotencyKey, Date.now() - 4 * 60_000);
    expect(await send(services, {})).toEqual({ skip: expect.stringContaining("may not have happened") });
    expect(discord.changes).toEqual([]);
  });

  test("a step that runs again long after the engine stopped doesn't post it again", async () => {
    const { services } = discordServices();
    await send(services, {});
    setSystemTime(Date.now() + 4 * 60_000);
    expect(await send(services, {})).toEqual({ skip: expect.stringContaining("may not have happened") });
    expect(discord.changes).toHaveLength(1);
  });

  test("a message that couldn't be saved is saved on the next try, not posted again", async () => {
    const { services, rows } = discordServices();
    const service = services.discord;
    if (!service) throw new Error("no Discord");
    let failures = 1;
    const flaky = { ...services, discord: { ...service, recordMessage: async (message: Parameters<typeof service.recordMessage>[0]) => (failures-- > 0 ? Promise.reject(new Error("db blip")) : service.recordMessage(message)) } };
    await expect(send(flaky, {})).rejects.toThrow("db blip");
    expect(await send(flaky, {})).toMatchObject({ ok: true });
    expect(discord.state.messages).toHaveLength(1);
    expect(rows.messages).toHaveLength(1);
  });

  test("a rate limit waits, and what Discord refuses says what to change", async () => {
    const { services } = discordServices();
    discord.slowDownNext(30);
    expect(await send(services, {})).toMatchObject({ retryAt: expect.any(Date), reason: "Discord asked us to wait." });
    discord.refuseNext(403, 50013);
    await expect(send(services, {})).rejects.toMatchObject({ retryable: false, userMessage: expect.stringContaining("needs View Channel, Send Messages") });
    discord.refuseNext(400, 50035);
    await expect(send(services, {})).rejects.toMatchObject({ retryable: false, userMessage: "Discord refused posting the message. Check its embed, pictures and buttons." });
    discord.refuseNext(500, 0);
    await expect(send(services, {})).rejects.toMatchObject({ retryable: true });
  });

  test("without the bot's token the step says so", async () => {
    await expect(send(servicesWith({}), {})).rejects.toMatchObject({ retryable: false, userMessage: expect.stringContaining("Discord bot isn't set up") });
    expect(discord.changes).toEqual([]);
  });
});

describe("Edit and delete a Discord message", () => {
  test("replaces all of it, what is left out too, and never pings", async () => {
    const { services } = discordServices();
    await send(services, { buttons: [{ id: "a", label: "Vote", name: "vote" }] });
    expect(await edit(services, { text: "{{ event.said }}" })).toMatchObject({ ok: true, outputs: { messageId: "900000000000000001" } });
    expect(discord.changes[1]).toMatchObject({ method: "PATCH", path: `/channels/${CHAT}/messages/900000000000000001`, body: { content: "@\u200beveryone hi", embeds: [], components: [], allowed_mentions: { parse: [] } } });
  });

  test("only a message of this very workflow, in a server that is still theirs", async () => {
    const { services, rows } = discordServices();
    await send(services, {});
    for (const run of [edit(services, {}, { workflowId: "99999999-9999-4999-8999-999999999999" }), remove(services, { workflowId: "99999999-9999-4999-8999-999999999999" }), remove(services, { userId: "somebody-else" })]) {
      expect(await run).toEqual({ skip: expect.stringContaining("no message of this workflow") });
    }
    rows.servers[ctx.userId] = [THEIRS];
    await expect(edit(services, {})).rejects.toMatchObject({ retryable: false });
    await expect(remove(services)).rejects.toMatchObject({ retryable: false });
    expect(discord.changes).toHaveLength(1);
  });

  test("a message somebody deleted in Discord is a skip, and is forgotten", async () => {
    const { services, rows } = discordServices();
    await send(services, {});
    discord.state.messages.length = 0;
    expect(await edit(services, {})).toEqual({ skip: expect.stringContaining("it was deleted") });
    expect(rows.messages).toEqual([]);
  });

  test("deletes it once, also after a lost answer", async () => {
    const { services, rows } = discordServices();
    await send(services, {});
    discord.loseNextAnswer();
    await expect(remove(services)).rejects.toMatchObject({ retryable: true });
    expect(await remove(services)).toEqual({ ok: true, message: "Deleted the message" });
    expect(discord.state.messages).toEqual([]);
    expect(rows.messages).toEqual([]);
    expect(await remove(services)).toEqual({ skip: expect.any(String) });
  });
});

describe("Pin a Discord message", () => {
  const FIRST = "900000000000000001";
  const NOTHING = { skip: "There's no message of this workflow to change: it was deleted, or it was never sent." };

  test("pins the message of this workflow, and once more after a lost answer is fine", async () => {
    const { services } = discordServices();
    await send(services, {});
    discord.loseNextAnswer();
    await expect(pin(services)).rejects.toMatchObject({ retryable: true });
    expect(await pin(services)).toEqual({ ok: true, message: "Pinned the message" });
    expect(discord.changes.at(-1)).toMatchObject({ method: "PUT", path: `/channels/${CHAT}/messages/pins/${FIRST}`, reason: expect.any(String) });
    expect(discord.state.pinned).toEqual([FIRST]);
  });

  test("never one of another workflow or in a server that isn't theirs any more, and one that is deleted is skipped", async () => {
    const { services, rows } = discordServices();
    await send(services, {});
    expect(await pin(services, { workflowId: "another" })).toEqual(NOTHING);
    rows.servers[ctx.userId] = [THEIRS];
    await expect(pin(services)).rejects.toMatchObject({ retryable: false });
    expect(discord.state.pinned).toEqual([]);
    rows.servers[ctx.userId] = [MINE];
    discord.state.messages = [];
    expect(await pin(services)).toEqual(NOTHING);
    expect(rows.messages).toEqual([]);
  });

  test("a channel full of pins is a skip that says so, and a missing permission is named", async () => {
    const { services, rows } = discordServices();
    await send(services, {});
    discord.refuseNext(400, 30003);
    expect(await pin(services)).toEqual({ skip: "That channel has as many pinned messages as Discord allows. Unpin one in Discord first." });
    expect(rows.messages).toHaveLength(1);
    discord.refuseNext(403, 50013);
    await expect(pin(services)).rejects.toMatchObject({ retryable: false, userMessage: expect.stringContaining("Pin Messages") });
  });
});
