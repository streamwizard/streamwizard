import { afterEach, describe, expect, setSystemTime, test } from "bun:test";
import { discordCreateEvent, discordCreateThread } from "@repo/workflows/catalog/discord-messages";
import { ctx } from "../twitch/test-kit";
import type { StepContext, StepServices } from "../types";
import { createEventHandler } from "./events";
import { CHAT, CHAT_TOO, discordServices, fakeDiscord, FORUM, MINE, MINE_TOO, NEWS, THEIR_CHAT, THEIRS, VOICE } from "./test-kit";
import { createThreadHandler } from "./threads";

const discord = fakeDiscord();
afterEach(() => void setSystemTime());
const MESSAGE = "500000000000000001";
const scope = { event: {}, steps: { sent: { messageId: MESSAGE } } };

describe("Start a Discord thread", () => {
  const start = (services: StepServices, config: object, over: Partial<StepContext> = {}) =>
    createThreadHandler.run({ config: discordCreateThread.config.parse({ name: "Votes", ...config }), scope, ctx: { ...ctx, ...over }, services });
  const mine = { guildId: MINE, channelId: CHAT, messageId: MESSAGE, workflowId: ctx.workflowId, userId: ctx.userId };
  const under = { under: "message", messageId: "{{ steps.sent.messageId }}" };

  test("in a text or an announcement channel, each with its own kind of thread", async () => {
    const { services } = discordServices();
    expect(await start(services, { channelId: CHAT })).toEqual({
      ok: true,
      message: "Started a thread in #channel-01",
      outputs: { threadId: "900000000000000001", url: `https://discord.com/channels/${MINE}/900000000000000001` },
    });
    await start(services, { channelId: NEWS }, { idempotencyKey: "another step" });
    expect(discord.changes.map(({ body }) => body.type)).toEqual([11, 10]);
  });

  test("not in another streamer's server, a forum, a voice channel or a thread", async () => {
    const { services } = discordServices();
    await start(services, { channelId: CHAT });
    for (const channelId of [THEIR_CHAT, FORUM, VOICE, "900000000000000001"]) await expect(start(services, { channelId })).rejects.toMatchObject({ retryable: false });
    expect(discord.changes).toHaveLength(1);
  });

  test("a lost answer leaves it, so there are never two", async () => {
    const { services } = discordServices();
    discord.loseNextAnswer();
    expect(await start(services, { channelId: CHAT })).toEqual({ skip: expect.stringContaining("may not have happened") });
    expect(discord.state.threads).toHaveLength(1);
  });

  test("a step that runs again after the engine stopped leaves it; after a clear no it does start one", async () => {
    const { services } = discordServices();
    discord.refuseNext(403, 50013);
    await expect(start(services, { channelId: CHAT })).rejects.toMatchObject({ retryable: false });
    expect(await start(services, { channelId: CHAT })).toMatchObject({ ok: true });
    expect(await start(services, { channelId: CHAT })).toEqual({ skip: expect.stringContaining("may not have happened") });
    expect(discord.state.threads).toHaveLength(1);
  });

  test("under a message of this workflow, once, also after a lost answer", async () => {
    const { services } = discordServices({ messages: [mine] });
    discord.state.messages.push({ id: MESSAGE, channel: CHAT, body: {} });
    discord.loseNextAnswer();
    await expect(start(services, under)).rejects.toMatchObject({ retryable: true });
    expect(await start(services, under)).toMatchObject({ ok: true, outputs: { threadId: MESSAGE } });
    expect(discord.state.threads).toHaveLength(1);
  });

  test("not under a message another workflow sent", async () => {
    const { services } = discordServices({ messages: [{ ...mine, workflowId: "99999999-9999-4999-8999-999999999999" }] });
    expect(await start(services, under)).toEqual({ skip: expect.stringContaining("no message of this workflow") });
    expect(discord.changes).toEqual([]);
  });
});

describe("Add a Discord event", () => {
  const twitch = { search: { lookupUser: async () => ({ login: "streamer" }) } };
  const when = { days: [0, 1, 2, 3, 4, 5, 6], time: "20:00", timeZone: "UTC" };
  const add = (services: StepServices, config: object = {}, over: Partial<StepContext> = {}) =>
    createEventHandler.run({ config: discordCreateEvent.config.parse({ name: "Game night", when, minutes: 90, ...config }), scope, ctx: { ...ctx, ...over }, services });

  test("at the next of the days, on the streamer's Twitch channel", async () => {
    const { services } = discordServices({}, twitch);
    const result = await add(services);
    const { body = {}, path } = discord.changes[0] ?? {};
    const start = String(body.scheduled_start_time);
    expect(path).toBe(`/guilds/${MINE}/scheduled-events`);
    expect(start).toEndWith("T20:00:00.000Z");
    expect(Date.parse(start)).toBeGreaterThan(Date.now());
    expect(Date.parse(String(body.scheduled_end_time)) - Date.parse(start)).toBe(90 * 60_000);
    expect(body.entity_metadata).toEqual({ location: "https://www.twitch.tv/streamer" });
    expect(result).toMatchObject({ ok: true, outputs: { url: `https://discord.com/events/${MINE}/900000000000000001`, startsAt: start } });
  });

  test("in the server that started the workflow, and never in somebody else's", async () => {
    const { services } = discordServices({ servers: { [ctx.userId]: [MINE, MINE_TOO] } }, twitch);
    await add(services, {}, { eventServerId: MINE_TOO });
    expect(discord.changes[0]?.path).toBe(`/guilds/${MINE_TOO}/scheduled-events`);
    await expect(add(services, { serverId: THEIRS })).rejects.toMatchObject({ retryable: false });
    await expect(add(services, {}, { eventServerId: THEIRS })).rejects.toMatchObject({ retryable: false });
    expect(discord.changes).toHaveLength(1);
  });

  test("a lost answer is looked up, so it's there once", async () => {
    const { services } = discordServices({}, twitch);
    discord.loseNextAnswer();
    await expect(add(services)).rejects.toMatchObject({ retryable: true });
    expect(await add(services)).toMatchObject({ ok: true, outputs: { url: expect.stringContaining("900000000000000001") } });
    expect(discord.state.events).toHaveLength(1);
  });

  test("a step that runs again after the engine stopped finds the event it added", async () => {
    const { services } = discordServices({}, twitch);
    const first = await add(services);
    expect(await add(services)).toEqual(first);
    expect(discord.state.events).toHaveLength(1);
  });

  test("isn't added for a day later too when its time comes before the next try", async () => {
    const { services } = discordServices({}, twitch);
    setSystemTime(new Date("2026-06-01T19:59:30Z"));
    const first = await add(services);
    setSystemTime(new Date("2026-06-01T20:00:30Z"));
    expect(await add(services)).toEqual(first);
    expect(discord.state.events).toHaveLength(1);
  });

  test("a full server says what to do", async () => {
    const { services } = discordServices({}, twitch);
    discord.refuseNext(400, 30038);
    await expect(add(services)).rejects.toMatchObject({ retryable: false, userMessage: expect.stringContaining("100 events") });
    discord.refuseNext(403, 50013);
    await expect(add(services)).rejects.toMatchObject({ retryable: false, userMessage: expect.stringContaining("needs Create Events") });
  });
});

test("the second server's channels are the streamer's too", async () => {
  const { services } = discordServices({ servers: { [ctx.userId]: [MINE, MINE_TOO] } });
  const config = discordCreateThread.config.parse({ name: "Votes", channelId: CHAT_TOO });
  expect(await createThreadHandler.run({ config, scope, ctx, services })).toMatchObject({ outputs: { url: `https://discord.com/channels/${MINE_TOO}/900000000000000001` } });
});
