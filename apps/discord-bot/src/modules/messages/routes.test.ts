import { beforeEach, expect, test } from "bun:test";
import { botRefusalSchema, SERVER_ROUTES } from "@repo/discord-bot-client/contract";
import * as bot from "@/test/fake-bot";
import { rowsOf, type Row } from "@/test/fake-database";
import { linkServer } from "@/test/fill-server";
import { design, embed, postsIn, resetMessages, serverForMessages, textsIn } from "@/test/fake-messages";

const client = await bot.startBot();
const { FEATURES } = await import("@/modules/features");
const { dropServerAccess } = await import("@/modules/servers/access");

const GUILD = "90000000000000002";
const ID = "00000000-0000-4000-8000-000000000001";
const { general } = bot.idsIn(GUILD);

let server: Row;

/** One request of the dashboard, after its token was checked. */
async function ask(name: "publishMessage" | "takeDownMessage" | "deleteMessage", { guildId = GUILD, id = ID, json = {} }: { guildId?: string; id?: string; json?: unknown } = {}) {
  const route = FEATURES.flatMap(({ serverRoutes = [] }) => serverRoutes).find(({ path }) => path === SERVER_ROUTES[name].path);
  if (!route) throw new Error(`Nothing answers ${name}`);
  return route.answer({ client, guildId, id, json });
}
const publish = (json: unknown = { channelId: general }, id?: string) => ask("publishMessage", { json, id });

beforeEach(() => {
  bot.resetBot();
  resetMessages();
  serverForMessages(GUILD);
  server = linkServer(GUILD);
  dropServerAccess(GUILD);
  rowsOf("users").push({ id: server.user_id, name: "Someone", email: null, avatar_url: null });
  rowsOf("integrations_twitch").push({ user_id: server.user_id, twitch_user_id: "1", twitch_username: "Streamer", profile_image_url: null, broadcaster_type: "" });
  rowsOf("discord_built_messages").push({ id: ID, guild_id: GUILD, name: "Rules", draft: design(embed("e", "By [streamer.name]")), published: null, channel_id: null, message_ids: [] });
});

test("publish answers where the message is, with the names of the server's own account in it", async () => {
  const { status, body } = await publish();
  expect(status).toBe(200);
  expect(SERVER_ROUTES.publishMessage.answer.parse(body)).toEqual({ ok: true, channelId: general, messageIds: postsIn(general).map(({ id }) => id) });
  expect(textsIn(general)).toEqual(["By Streamer"]);
});

test("a refusal has a code and a sentence", async () => {
  const { status, body } = await publish({ channelId: bot.idsIn(GUILD).lobby });
  expect(status).toBe(409);
  expect(botRefusalSchema.parse(body)).toMatchObject({ code: "channel", error: expect.stringContaining("Pick another one") });
  expect((await publish(undefined, "00000000-0000-4000-8000-000000000009")).status).toBe(404);
});

test("a request that makes no sense is turned down before anything is read", async () => {
  bot.forgetTraces();
  expect((await publish({ channelId: "general" })).status).toBe(400);
  expect((await publish(undefined, "1")).status).toBe(400);
  expect(bot.sent).toEqual([]);
});

test("a server that has ended can clean up, but gets nothing new", async () => {
  await publish();
  server.has_plan = false;
  dropServerAccess(GUILD);
  expect((await publish()).body).toMatchObject({ code: "ended" });
  expect(await ask("takeDownMessage")).toEqual({ status: 200, body: { ok: true } });
  expect(postsIn(general)).toEqual([]);
  expect(rowsOf("discord_built_messages")).toMatchObject([{ channel_id: null, message_ids: [], published: null }]);
  expect(await ask("deleteMessage")).toEqual({ status: 200, body: { ok: true } });
  expect(rowsOf("discord_built_messages")).toEqual([]);
});

test("a server the bot isn't in, and our own, aren't for these routes", async () => {
  bot.inServer(bot.OWN_SERVER);
  for (const guildId of [bot.OWN_SERVER, "90000000000000009"]) {
    for (const name of ["takeDownMessage", "deleteMessage"] as const) {
      expect((await ask(name, { guildId })).body).toMatchObject({ code: "not_in_server" });
    }
    expect((await ask("publishMessage", { guildId, json: { channelId: general } })).body).toMatchObject({ code: "not_in_server" });
  }
});
