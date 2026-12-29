import { beforeAll, beforeEach, expect, test } from "bun:test";
import { BOT_ID, discordAnswers, idsIn, inServer, NEWCOMER_ID, OWNER_ID, resetBot, settle, startQuietBot } from "@/test/fake-bot";
import { rowsOf } from "@/test/fake-database";
import { linkServer } from "@/test/fill-server";
import { letEmbed, messageAnswers, posted, refusal, resetMessages } from "@/test/fake-messages";
import { createMessage } from "@repo/discord-message";
import type { Client, Guild } from "discord.js";

const { dropServerAccess } = await import("@/modules/servers/access");
const { testWelcome } = await import("./test-welcome");

const SERVER = "10000000000000009";
const ids = idsIn(SERVER);

let client: Client<true>;
let guild: Guild;

const save = (patch: object = {}) =>
  Object.assign(rowsOf("discord_server_settings")[0]!, {
    welcome_channel_id: ids.general,
    welcome_message: createMessage([
      { type: "embed", title: "", description: "Hi {user}", color: 1, fields: [], footer: "" },
    ]),
    welcome_texts: [],
    ...patch,
  });

beforeAll(async () => {
  client = await startQuietBot();
});
beforeEach(async () => {
  await settle();
  resetBot();
  resetMessages();
  inServer(SERVER);
  letEmbed(SERVER, true);
  await settle();
  guild = client.guilds.cache.get(SERVER)!;
  rowsOf("discord_server_settings").push({
    guild_id: SERVER,
    welcome_enabled: false,
    welcome_channel_id: null,
    welcome_message: null,
  });
});

test("a test looks like the real one, notifies nobody and can be sent again", async () => {
  save();
  expect(await testWelcome(guild, OWNER_ID)).toEqual({ channelId: ids.general });
  await testWelcome(guild, OWNER_ID);
  expect(posted).toHaveLength(2);
  for (const { body } of posted) {
    expect(JSON.stringify(body)).toContain(`Hi <@${OWNER_ID}>`);
    expect(body).toMatchObject({ allowed_mentions: { parse: [], users: [] } });
  }
});

test("a test is there once when Discord's answer got lost", async () => {
  save();
  const usual = discordAnswers.with!;
  let isLost = false;
  discordAnswers.with = (method, path) => {
    const answer = usual(method, path);
    if (method !== "POST" || isLost) return answer;
    isLost = true;
    return new Response("", { status: 502 });
  };
  await testWelcome(guild, OWNER_ID);
  expect(isLost).toBe(true);
  expect(posted).toHaveLength(1);
});

test.each([
  ["nothing is saved", { welcome_message: null }, "not_found"],
  ["no channel is chosen", { welcome_channel_id: null }, "channel"],
  ["the channel isn't one for messages", { welcome_channel_id: ids.lobby }, "channel"],
])("a test when %s says what to do first", async (_what, patch, code) => {
  save(patch);
  await expect(testWelcome(guild, OWNER_ID)).rejects.toMatchObject({ code });
  expect(posted).toEqual([]);
});

test("a picture from outside the owner's media library is named", async () => {
  resetBot();
  inServer(SERVER);
  letEmbed(SERVER, true);
  await settle();
  linkServer(SERVER);
  dropServerAccess(SERVER);
  guild = client.guilds.cache.get(SERVER)!;
  const image = { url: "https://cdn.streamwizard.test/discord-banners/1/a.jpg" };
  save({ welcome_message: createMessage([{ type: "embed", title: "Hi", description: "", color: 1, fields: [], footer: "", image }]) });
  await expect(testWelcome(guild, OWNER_ID)).rejects.toMatchObject({
    code: "design",
    message: expect.stringContaining("one of the pictures"),
  });
  expect(posted).toEqual([]);
});

test("a missing permission is named", async () => {
  letEmbed(SERVER, false);
  save();
  await expect(testWelcome(guild, OWNER_ID)).rejects.toMatchObject({
    code: "channel",
    message: expect.stringContaining("Embed Links"),
  });
});

test.each([NEWCOMER_ID, null])("without the person who added the bot, it welcomes itself", async (memberId) => {
  save();
  await testWelcome(guild, memberId);
  expect(JSON.stringify(posted[0]!.body)).toContain(`Hi <@${BOT_ID}>`);
});

test("a no from Discord is an answer too", async () => {
  save();
  messageAnswers.with = (method) => (method === "POST" ? refusal(403, 50013) : null);
  await expect(testWelcome(guild, OWNER_ID)).rejects.toMatchObject({ code: "channel" });
  messageAnswers.with = (method) => (method === "POST" ? refusal(400, 50035) : null);
  await expect(testWelcome(guild, OWNER_ID)).rejects.toMatchObject({ code: "design" });
  messageAnswers.with = (method) => (method === "POST" ? refusal(401, 0) : null);
  await expect(testWelcome(guild, OWNER_ID)).rejects.not.toHaveProperty("name", "BotRefusalError");
});
