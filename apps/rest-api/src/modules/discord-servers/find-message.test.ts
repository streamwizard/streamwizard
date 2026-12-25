import { afterEach, beforeEach, expect, it, mock, spyOn } from "bun:test";
import { DiscordMessageFlag } from "@repo/discord-api";
import { discordNonce } from "@repo/discord-api/nonce";
import { BOT_TOKEN, fakeChannels } from "./posts.fixture";

mock.module("@/env", () => ({ env: { DISCORD_BOT_TOKEN: BOT_TOKEN } }));
const pace = await import("./discord-pace");
const { componentIdFor, findMessage, withComponentId } = await import("./find-message");

const SENT_AT = Date.parse("2027-03-01T12:00:00.000Z");
const WHERE = { guildId: "1", channelId: "c1", since: new Date(SENT_AT) };
const ID = componentIdFor(discordNonce("alerts", "post"));

const realFetch = globalThis.fetch;
let discord: ReturnType<typeof fakeChannels>;
beforeEach(() => {
  process.env.DISCORD_BOT_TOKEN = BOT_TOKEN;
  discord = fakeChannels();
  globalThis.fetch = discord.fetch;
  spyOn(pace, "takeTurn").mockResolvedValue(true);
});
afterEach(() => {
  mock.restore();
  globalThis.fetch = realFetch;
  delete process.env.DISCORD_BOT_TOKEN;
});

const add = (id: string, body: Record<string, unknown>, minutes = 0) =>
  discord.messages.push({ id, channelId: "c1", nonce: "", sentAt: SENT_AT + minutes * 60_000, body });
const chatter = (count: number, minutes = 1) => {
  for (let i = 0; i < count; i++) add(`chat-${minutes}-${i}`, { content: "Hi", author: "5" }, minutes);
};

it("puts a number on a message that is the same for the same post, and that Discord takes", () => {
  const message = { flags: DiscordMessageFlag.IsComponentsV2, components: [{ type: 10, content: "Live" }, { type: 14 }] } as const;
  const numbered = withComponentId({ ...message, components: [...message.components] }, ID);
  expect<unknown>(numbered).toEqual({ ...message, components: [{ type: 10, content: "Live", id: ID }, { type: 14 }] });
  expect(componentIdFor(discordNonce("alerts", "other"))).not.toBe(ID);
  // A whole number of 32 bits, above 0 and above what Discord gives out itself.
  expect(ID).toBeGreaterThan(1_000_000);
  expect(ID).toBeLessThan(2 ** 31);
});

it("finds a message by its number, and a plain one by its own line", async () => {
  add("other", { components: [{ type: 10, id: 7 }] });
  add("mine", { components: [{ type: 10, id: ID }, { type: 14, id: 1 }] });
  add("longer", { content: "Look\nhttps://clips.twitch.tv/Abc-2" });
  add("clip", { content: "Look\nhttps://clips.twitch.tv/Abc" });
  expect(await findMessage(WHERE, { componentId: ID })).toBe("mine");
  expect(await findMessage(WHERE, { says: "https://clips.twitch.tv/Abc" })).toBe("clip");
  expect(await findMessage(WHERE, { says: "https://clips.twitch.tv/Gone" })).toBeNull();
});

it("only counts the bot's own messages from after the first try", async () => {
  add("before", { content: "A line" }, -10);
  add("somebody's", { content: "A line", author: "5" });
  expect(await findMessage(WHERE, { says: "A line" })).toBeNull();
});

it("looks further back in a busy channel, and doesn't say it isn't there when it can't look far enough", async () => {
  add("mine", { content: "A line" });
  chatter(300);
  expect(await findMessage(WHERE, { says: "A line" })).toBe("mine");
  chatter(300, 2);
  expect(await findMessage(WHERE, { says: "A line" })).toBe("unknown");
});

it("knows it isn't there once it sees messages from before the first try", async () => {
  chatter(200, -30);
  chatter(50);
  expect(await findMessage(WHERE, { says: "A line" })).toBeNull();
  expect(discord.requests).toHaveLength(1);
});

it("tells an empty channel from one whose history the bot can't read", async () => {
  expect(await findMessage(WHERE, { says: "A line" })).toBeNull();
  add("mine", { content: "A line" });
  discord.rules.canReadHistory = false;
  expect(await findMessage(WHERE, { says: "A line" })).toBe("unknown");
});

it("doesn't trust the numbers when Discord doesn't give them back", async () => {
  add("edited", { components: [{ type: 10 }] });
  expect(await findMessage(WHERE, { componentId: ID })).toBeNull();
  add("mine", { components: [{ type: 10, id: undefined }] });
  expect(await findMessage(WHERE, { componentId: ID })).toBe("unknown");
});

it("counts a deleted channel as one without the message, and passes on that Discord doesn't answer", async () => {
  discord.answer("c1", { status: 404, code: 10003 });
  expect(await findMessage(WHERE, { componentId: ID })).toBeNull();
  discord.answer("c1", { status: 503, code: 0 });
  await expect(findMessage(WHERE, { componentId: ID })).rejects.toMatchObject({ kind: "unavailable" });
});
