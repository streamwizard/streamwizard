import { afterEach, beforeAll, beforeEach, describe, expect, setSystemTime, test } from "bun:test";
import * as bot from "@/test/fake-bot";
import { rowsOf } from "@/test/fake-database";
import { letEmbed, posted, resetMessages } from "@/test/fake-messages";
import { linkServer } from "@/test/fill-server";
import { createMessage } from "@repo/discord-message";
import type { Client } from "discord.js";

// The leave message as the running bot has it: through Discord's events and
// the dashboard's calls.

const { FEATURES } = await import("@/modules/features");
const { dropServerCaches, syncServer } = await import("@/modules/servers/sync-server");
const { banWait, memberLeft } = await import("./departures");
const { finishMemberPosts } = await import("./member-post");

const SERVER = "10000000000000061";
const ids = bot.idsIn(SERVER);
const saved = (description = "{name} left. We're with {member_count} now.") =>
  JSON.parse(JSON.stringify(createMessage([{ type: "embed", title: "", description, color: 1, fields: [], footer: "", picture: "member" }])));

let client: Client<true>;
let nextMember = 0;

function setUp(settings: Record<string, unknown> = {}, server: Record<string, unknown> = {}): void {
  linkServer(SERVER, server, {
    welcome_enabled: false,
    join_role_enabled: false,
    join_role_id: null,
    live_role_id: null,
    leave_enabled: true,
    leave_channel_id: ids.general,
    leave_message: saved(),
    leave_texts: [],
    ...settings,
  });
  dropServerCaches(SERVER);
}

const userOf = (id: string, more: object = {}) => ({ id, username: `user-${id}`, discriminator: "0", avatar: null, ...more });
const newId = () => `7000000000000${String(++nextMember).padStart(5, "0")}`;

/** Somebody the bot knows, who joined before. */
function member(patch: Record<string, unknown> = {}): string {
  const id = newId();
  bot.servers.get(SERVER)!.members.set(id, []);
  bot.gateway("GUILD_MEMBER_ADD", bot.memberPayload(SERVER, id, { pending: false, ...patch }));
  return id;
}
const leaves = (id: string, more: object = {}) => bot.gateway("GUILD_MEMBER_REMOVE", { guild_id: SERVER, user: userOf(id, more) });
const isBanned = (id: string) => bot.gateway("GUILD_BAN_ADD", { guild_id: SERVER, user: userOf(id) });
/** Until the wait for a ban is over and everything went out. */
async function done(): Promise<void> {
  await bot.settle();
  await Bun.sleep(banWait.ms + 20);
  await bot.settle();
}
const problems = () => rowsOf("discord_server_problems").map((row) => `${row.feature}:${row.code}`);

beforeAll(async () => {
  banWait.ms = 30;
  client = await bot.startBot();
});
afterEach(() => void setSystemTime());
beforeEach(async () => {
  await done();
  bot.resetBot();
  resetMessages();
  bot.inServer(SERVER);
  letEmbed(SERVER, true);
  await bot.settle();
  bot.forgetTraces();
});

describe("somebody leaves a streamer's server", () => {
  test("their name goes in the chosen channel, and nobody gets a ping", async () => {
    // Also not when the saved text tries to.
    setUp({ leave_message: saved("{name} left, {user} @everyone") });
    const id = member();
    await bot.settle();
    leaves(id);
    await done();
    expect(posted.map(({ channelId }) => channelId)).toEqual([ids.general]);
    expect(posted[0]!.body).toMatchObject({ allowed_mentions: { parse: [], users: [] } });
    expect(posted[0]!.body).not.toHaveProperty("content");
    const [embed] = posted[0]!.body.embeds as { description: string; thumbnail?: { url: string } }[];
    expect(embed!.description).toMatch(/^user-\d+ left, /);
    expect(embed!.thumbnail?.url).toStartWith("https://cdn.discordapp.com/");
    expect(bot.reported).toEqual([]);
  });

  test("also somebody the bot didn't come across since it started", async () => {
    setUp();
    const id = newId();
    leaves(id);
    await done();
    expect(JSON.stringify(posted)).toContain(`user-${id} left`);
  });

  test("once, when a copy of the bot that just started hears it too", async () => {
    setUp();
    setSystemTime(new Date("2027-03-01T18:00:31.000Z"));
    const id = member();
    await bot.settle();
    leaves(id);
    // Now nobody knows any more when they joined.
    leaves(id);
    await done();
    expect(posted).toHaveLength(1);
    setSystemTime(new Date("2027-03-01T18:02:00.000Z"));
    leaves(id);
    await done();
    expect(posted).toHaveLength(2);
  });

  test("again, when they come back and are gone within the same seconds", async () => {
    setUp();
    setSystemTime(new Date("2027-03-01T18:00:31.000Z"));
    const id = member({ joined_at: "2027-01-01T00:00:00.000Z" });
    await bot.settle();
    leaves(id);
    await done();
    setSystemTime(new Date("2027-03-01T18:00:33.000Z"));
    bot.gateway("GUILD_MEMBER_ADD", bot.memberPayload(SERVER, id, { pending: false, joined_at: "2027-03-01T18:00:33.000Z" }));
    await bot.settle();
    leaves(id);
    await done();
    expect(posted).toHaveLength(2);
  });

  test("also when the bot stops right after", async () => {
    setUp();
    leaves(member());
    await bot.settle();
    expect(posted).toEqual([]);
    await finishMemberPosts();
    expect(posted).toHaveLength(1);
  });

  test("not for a ban, whichever of the two events comes first", async () => {
    setUp();
    const [first, second] = [member(), member()];
    isBanned(first);
    leaves(first);
    leaves(second);
    isBanned(second);
    await done();
    expect(posted).toEqual([]);
  });

  test("not for a bot, nor for who never got past the rules", async () => {
    setUp();
    const waiting = member({ pending: true });
    leaves(newId(), { bot: true });
    leaves(waiting);
    await done();
    expect(posted).toEqual([]);
  });

  test("a crowd that leaves at once gets a limited number", async () => {
    setUp();
    const members = client.guilds.cache.get(SERVER)!.members.cache;
    const crowd = Array.from({ length: 40 }, () => member()).map((id) => members.get(id)!);
    const settings = { leave_enabled: true, leave_channel_id: ids.general, leave_message: saved(), leave_texts: [] };
    await Promise.all(crowd.map((one) => memberLeft(one, settings)));
    expect(posted).toHaveLength(20);
  });

  test.each([
    ["switched off", { leave_enabled: false }, {}],
    ["without a plan", {}, { has_plan: false }],
  ])("nothing happens %s", async (_what, settings, server) => {
    setUp(settings, server);
    leaves(newId());
    await done();
    expect(bot.sent).toEqual([]);
  });
});

test("the dashboard hears what is wrong before anybody leaves", async () => {
  setUp({ leave_channel_id: ids.lobby });
  await syncServer(client.guilds.cache.get(SERVER)!);
  expect(problems()).toEqual(["leave:channel_gone"]);
  rowsOf("discord_server_settings")[0]!.leave_channel_id = ids.general;
  dropServerCaches(SERVER);
  await syncServer(client.guilds.cache.get(SERVER)!);
  expect(problems()).toEqual([]);
});

test("a test can be sent while it is still off, and says what is missing", async () => {
  setUp({ leave_enabled: false });
  const route = FEATURES.flatMap(({ serverRoutes = [] }) => serverRoutes).find(({ path }) => path === "/leave-test")!;
  const ask = () => route.answer({ client, guildId: SERVER, id: undefined, json: {} });
  expect(await ask()).toEqual({ status: 200, body: { ok: true, channelId: ids.general } });
  expect(posted).toHaveLength(1);
  rowsOf("discord_server_settings")[0]!.leave_message = null;
  expect(await ask()).toMatchObject({ status: 404, body: { error: "There is no leave message yet. Write one and save it first." } });
});
