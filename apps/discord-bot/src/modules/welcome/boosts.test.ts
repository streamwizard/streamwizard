import { beforeAll, beforeEach, describe, expect, test } from "bun:test";
import * as bot from "@/test/fake-bot";
import { letEmbed, posted, resetMessages } from "@/test/fake-messages";
import { linkServer } from "@/test/fill-server";
import { createMessage } from "@repo/discord-message";
import { GatewayDispatchEvents, type Client } from "discord.js";

// The boost message as the running bot has it, through Discord's events.

const { FEATURES } = await import("@/modules/features");
const { dropServerCaches } = await import("@/modules/servers/sync-server");
const { countWait, forgetThanked, listenToBoosts } = await import("./boosts");

const SERVER = "10000000000000062";
const ids = bot.idsIn(SERVER);
const saved = JSON.parse(
  JSON.stringify(createMessage([{ type: "embed", title: "", description: "{user} makes it {boost_count}", color: 1, fields: [], footer: "", picture: "member" }])),
);

let client: Client<true>;

function setUp(settings: Record<string, unknown> = {}): void {
  linkServer(SERVER, {}, {
    welcome_enabled: false,
    join_role_enabled: false,
    join_role_id: null,
    live_role_id: null,
    boost_enabled: true,
    boost_channel_id: ids.general,
    boost_message: saved,
    boost_texts: [],
    ...settings,
  });
  dropServerCaches(SERVER);
}

const minutesAgo = (minutes: number) => new Date(Date.now() - minutes * 60_000).toISOString();
const members = () => client.guilds.cache.get(SERVER)!.members.cache;
/** As Discord sends it: whoever listens to the raw events hears it before discord.js knows. */
function changes(patch: Record<string, unknown>): void {
  const data = bot.memberPayload(SERVER, bot.OTHER_ID, patch);
  client.ws.emit(GatewayDispatchEvents.GuildMemberUpdate, data, 0);
  bot.gateway("GUILD_MEMBER_UPDATE", data);
}
const discordSays = () => bot.gateway("MESSAGE_CREATE", { ...bot.messagePayload(SERVER, ""), type: 8, author: { id: bot.OTHER_ID, username: "other", discriminator: "0", avatar: null } });
async function done(): Promise<void> {
  await bot.settle();
  await Bun.sleep(countWait.ms + 20);
  await bot.settle();
}

beforeAll(async () => {
  countWait.ms = 30;
  client = await bot.startBot();
  // This bot never gets the event for being ready.
  listenToBoosts(client);
});
beforeEach(async () => {
  await done();
  bot.resetBot();
  resetMessages();
  forgetThanked();
  bot.inServer(SERVER);
  letEmbed(SERVER, true);
  await bot.settle();
  // Somebody the bot knows, who doesn't boost.
  changes({ premium_since: null });
  await bot.settle();
  bot.forgetTraces();
});

describe("somebody boosts a streamer's server", () => {
  test("they are thanked once, with a ping, their picture and the new number of boosts", async () => {
    setUp();
    changes({ premium_since: minutesAgo(0) });
    discordSays();
    bot.gateway("GUILD_UPDATE", { ...bot.serverPayload(SERVER), premium_subscription_count: 7 });
    changes({ premium_since: minutesAgo(0), nick: "Booster" });
    await done();
    expect(posted.map(({ channelId }) => channelId)).toEqual([ids.general]);
    expect(posted[0]!.body).toMatchObject({ content: `<@${bot.OTHER_ID}>`, allowed_mentions: { parse: [], users: [bot.OTHER_ID] } });
    const [embed] = posted[0]!.body.embeds as { description: string; thumbnail?: { url: string } }[];
    expect(embed!.description).toBe(`<@${bot.OTHER_ID}> makes it 7`);
    expect(embed!.thumbnail?.url).toStartWith("https://cdn.discordapp.com/");
    expect(bot.reported).toEqual([]);
  });

  test("the first one also counts when Discord posts no message of its own", async () => {
    setUp();
    changes({ premium_since: minutesAgo(0) });
    await done();
    changes({ premium_since: minutesAgo(0), nick: "Booster" });
    await done();
    expect(posted).toHaveLength(1);
  });

  test("a second boost is in Discord's own message only", async () => {
    setUp();
    changes({ premium_since: minutesAgo(60 * 24 * 90) });
    await done();
    expect(posted).toEqual([]);
    discordSays();
    await done();
    expect(posted).toHaveLength(1);
  });

  test("after a restart nobody is thanked for an old boost, only for one of just now", async () => {
    setUp();
    members().delete(bot.OTHER_ID);
    changes({ premium_since: minutesAgo(10), nick: "A" });
    await done();
    expect(posted).toEqual([]);
    members().delete(bot.OTHER_ID);
    changes({ premium_since: minutesAgo(1), nick: "B" });
    await done();
    expect(posted).toHaveLength(1);
  });

  test("not for a bot, an ordinary message, or while it is off", async () => {
    setUp();
    changes({ premium_since: minutesAgo(0), user: { id: bot.OTHER_ID, username: "helper", discriminator: "0", bot: true } });
    bot.gateway("MESSAGE_CREATE", bot.messagePayload(SERVER));
    setUp({ boost_enabled: false });
    discordSays();
    await done();
    expect(posted).toEqual([]);
  });
});

test("a test can be sent while it is still off, and pings nobody", async () => {
  setUp({ boost_enabled: false });
  const route = FEATURES.flatMap(({ serverRoutes = [] }) => serverRoutes).find(({ path }) => path === "/boost-test")!;
  expect(await route.answer({ client, guildId: SERVER, id: undefined, json: {} })).toEqual({ status: 200, body: { ok: true, channelId: ids.general } });
  expect(posted[0]!.body).toMatchObject({ allowed_mentions: { parse: [], users: [] } });
});
