import { beforeEach, describe, expect, setSystemTime, test } from "bun:test";
import * as bot from "@/test/fake-bot";
import { outage, reads, rowsOf, type Row } from "@/test/fake-database";
import { linkServer } from "@/test/fill-server";

// The real bot, with Discord and the database in memory.

const client = await bot.startBot();
const { resetClipWaits } = await import("./find-clip");
const { NOT_HERE } = await import("@/modules/interactions/answers");
const { dropServerAccess } = await import("@/modules/servers/access");

const SERVER = "90000000000000061";
const OWNER = `owner-of-${SERVER}`;

/** Most viewed first, as the database would give them. */
const clip = (id: string, title: string | null, patch: Row = {}) =>
  rowsOf("clips").push({ id: `row-${id}`, twitch_clip_id: id, user_id: OWNER, title, creator_name: "Koala", broadcaster_name: "Streamer", view_count: 5, gone_from_twitch: false, ...patch });

type Body = { type?: number; data?: { content?: string; flags?: number; allowed_mentions?: Row; choices?: { name: string; value: string }[] } };
const bodies = () => bot.sent.filter(({ path }) => path.startsWith("/interactions/")).map(({ body }) => (body as Body).data ?? {});
async function use(word?: string) {
  bot.sent.length = 0;
  bot.useCommand(SERVER, "clip", word === undefined ? [] : [{ name: "clip", type: 3, value: word }]);
  await bot.settle();
  return bodies();
}
async function type(text: string) {
  bot.sent.length = 0;
  bot.typeCommand(SERVER, "clip", "clip", text);
  await bot.settle();
  return bodies()[0]?.choices;
}

function setUp(patch: Row = {}, switches: Row = {}) {
  bot.inServer(SERVER);
  linkServer(SERVER, patch, switches);
  dropServerAccess(SERVER);
}

beforeEach(() => {
  setSystemTime();
  bot.resetBot();
  resetClipWaits();
  setUp();
  clip("FallOne", "Big fall into the lake");
  clip("Dance", "The 100% dance");
  clip("NoTitle", "");
  clip("Someone", "A fall of somebody else", { user_id: "another-streamer" });
});

describe("while somebody types", () => {
  test("titles with that text come up, only of this streamer", async () => {
    expect(await type("FALL")).toEqual([{ name: "Big fall into the lake", value: "FallOne" }]);
    expect(await type("0%")).toEqual([{ name: "The 100% dance", value: "Dance" }]);
    expect(await type("nope")).toEqual([]);
  });

  test("nothing typed yet shows clips to pick from, one without a title too", async () => {
    expect((await type(""))!.map(({ name }) => name)).toEqual(["Big fall into the lake", "The 100% dance", "A clip without a title"]);
  });

  test("a long title fits", async () => {
    clip("Long", "long ".repeat(40));
    clip("Signs", "Road to Diamond | !discord | ranked_all_night | *drops* on ".repeat(3));
    const names = [...(await type("long"))!, ...(await type("diamond"))!].map(({ name }) => name.length);
    expect(names).toHaveLength(2);
    expect(Math.max(...names)).toBeLessThanOrEqual(100);
  });

  test("a title shows as it is, on one line", async () => {
    clip("Signs", "a *bold*  title |\n[clutch]");
    expect(await type("bold")).toEqual([{ name: "a *bold* title | [clutch]", value: "Signs" }]);
  });
});

describe("/clip", () => {
  test("posts the picked clip for everybody, with its player, and pings nobody", async () => {
    clip("Ping", "@everyone look");
    const [post] = await use("Ping");
    expect(post).toMatchObject({ content: "**@\u200beveryone look**\nClipped by Koala\nhttps://clips.twitch.tv/Ping", allowed_mentions: { parse: [] } });
    expect(post!.flags ?? 0).toBe(0);
  });

  test("with a word that wasn't picked from the list, the best one with it", async () => {
    expect((await use("dance"))[0]!.content).toContain("clips.twitch.tv/Dance");
  });

  test("without a word one of theirs", async () => {
    const [post] = await use();
    expect(post!.content).toMatch(/clips\.twitch\.tv\/(FallOne|Dance|NoTitle)$/);
  });

  test("never a clip of somebody else, also not by its id", async () => {
    const [no] = await use("Someone");
    expect(no).toMatchObject({ content: "No clip with that in the title. Try another word.", flags: 64 });
  });

  test("says so when there are none", async () => {
    rowsOf("clips").length = 0;
    expect((await use())[0]).toMatchObject({ content: "There are no clips of this channel yet.", flags: 64 });
  });

  test("one per person every 30 seconds, and a search without a result doesn't count", async () => {
    const start = Date.now();
    setSystemTime(start);
    await use("nope");
    expect((await use("dance"))[0]!.content).toContain("Dance");
    setSystemTime(start + 10_000);
    expect((await use("dance"))[0]).toMatchObject({ content: "One clip at a time. Try again in 20 seconds.", flags: 64 });
    setSystemTime(start + 31_000);
    expect((await use("dance"))[0]!.content).toContain("Dance");
  });

  test("a database that is away is no reason to wait", async () => {
    outage.of = (name) => name === "clips";
    expect((await use("dance"))[0]).toMatchObject({ flags: 64 });
    outage.of = null;
    expect((await use("dance"))[0]!.content).toContain("Dance");
  });

  // Discord's codes for an answer that came after three seconds, and for one that the other copy of the bot was first with.
  test.each([
    ["an answer that came too late is no reason to wait", 10062, "clips.twitch.tv/Dance"],
    ["a clip that the other copy of the bot posted counts", 40060, "One clip at a time."],
  ])("%s", async (_what, code, next) => {
    bot.discordAnswers.with = (_method, path) => (path.startsWith("/interactions/") ? Response.json({ code, message: "" }, { status: 400 }) : null);
    await use("dance");
    expect(bot.reported).toEqual([]);
    bot.discordAnswers.with = null;
    expect((await use("dance"))[0]!.content).toContain(next);
  });
});

test.each([
  ["with clips switched off", {}, { clips_enabled: false }],
  ["after the plan ended", { has_plan: false }, {}],
])("%s it doesn't work and reads no clips", async (_when, patch, switches) => {
  rowsOf("discord_servers").length = 0;
  rowsOf("discord_server_settings").length = 0;
  setUp(patch, switches);
  reads.length = 0;
  expect((await use("dance"))[0]).toMatchObject({ content: NOT_HERE, flags: 64 });
  expect(await type("dance")).toEqual([]);
  expect(reads.filter((name) => name.includes("clips"))).toEqual([]);
});

test("it is not in our own server", async () => {
  const { wantedCommands } = await import("@/modules/commands/wanted");
  const { getServerAccess } = await import("@/modules/servers/access");
  const names = async (id: string) => (await wantedCommands(client, id, await getServerAccess(id))).map(({ name }) => name);
  expect(await names(SERVER)).toContain("clip");
  expect(await names(bot.OWN_SERVER)).not.toContain("clip");
});
