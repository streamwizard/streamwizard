import { beforeEach, describe, expect, test } from "bun:test";
import { PermissionFlagsBits } from "discord.js";
import * as bot from "@/test/fake-bot";
import { functions, rowsOf, type Row } from "@/test/fake-database";
import { fault, messageAnswers, postsIn, refusal, resetMessages, serverForMessages, takeFromBot, textsIn } from "@/test/fake-messages";
// Before the bot: it takes the place of the workflow engine's queue.
import { addWorkflow, events, queued, save } from "@/modules/workflows/test-support";
import { linkServer } from "@/test/fill-server";

const client = await bot.startBot();
const { sendDueBirthdays } = await import("./jobs");
const { testBirthday } = await import("./test-birthday");
const { checkBirthdays } = await import("./setup");
const { dropServerCaches } = await import("@/modules/servers/sync-server");
const { startWorkflows } = await import("@/modules/workflows/jobs");
startWorkflows(client);

const GUILD = "90000000000000081";
const { general, memberRole } = bot.idsIn(GUILD);
const DAY = "2027-05-03";
const { MEMBER_ID, OTHER_ID, OWNER_ID } = bot;
const ACCOUNT = "00000000-0000-4000-8000-000000000001";
const GONE = "79999999999999999";

const settings = () => rowsOf("discord_server_settings").find((row) => row.guild_id === GUILD)!;
const birthdays = () => rowsOf("discord_birthdays");
const post = () => rowsOf("discord_birthday_posts")[0]!;
const problems = () => rowsOf("discord_server_problems").map(({ feature, code }) => [feature, code]);
const grants = () => rowsOf("discord_role_grants").filter((row) => row.source === "birthday");
const guild = () => client.guilds.cache.get(GUILD)!;
const dueSoon = () => Date.parse(String(post().next_try_at)) - Date.now();

const addBirthday = (discord_user_id: string, patch: Row = {}) =>
  birthdays().push({ guild_id: GUILD, discord_user_id, month: 5, day: 3, listed: false, celebrated_year: null, ...patch });

/** What the database functions do for one server, on its birthday morning. */
function claimsOf(kind: "birthdays" | "server_birthdays"): void {
  const row: Row = { guild_id: GUILD, kind, day: DAY, posts: 0, claimed_at: null, first_tried_at: null, next_try_at: null };
  rowsOf("discord_birthday_posts").push(row);
  functions.due_discord_birthdays = () => birthdays().filter(({ celebrated_year }) => celebrated_year !== 2027).map((birthday) => birthday.discord_user_id);
  functions.claim_discord_birthday_posts = () => {
    const at = new Date().toISOString();
    Object.assign(row, { claimed_at: at, first_tried_at: row.first_tried_at ?? at });
    return [structuredClone(row)];
  };
}
const round = async () => {
  await sendDueBirthdays(client, new AbortController().signal);
  await bot.settle();
};

beforeEach(() => {
  bot.resetBot();
  resetMessages();
  queued.length = 0;
  serverForMessages(GUILD);
  linkServer(GUILD, { user_id: ACCOUNT }, { birthdays_enabled: true, birthday_channel_id: general, birthday_message: null, birthday_role_id: null, birthday_time_zone: "UTC", birthday_ping: true });
  dropServerCaches(GUILD);
});

describe("whose birthday it is", () => {
  beforeEach(() => claimsOf("birthdays"));

  test("two people on one day are in one message, each pinged, and only once that year", async () => {
    addBirthday(MEMBER_ID);
    addBirthday(OTHER_ID);
    await round();
    const both = `<@${MEMBER_ID}> and <@${OTHER_ID}>`;
    expect(postsIn(general)).toHaveLength(1);
    expect(postsIn(general)[0]!.body).toMatchObject({ content: both, allowed_mentions: { parse: [], users: [MEMBER_ID, OTHER_ID] } });
    expect(textsIn(general)[0]).toContain(both);
    expect(birthdays().map((row) => row.celebrated_year)).toEqual([2027, 2027]);
    expect(post()).toMatchObject({ posts: 1, claimed_at: null, first_tried_at: null });
    expect(problems()).toEqual([]);
    await round();
    expect(postsIn(general)).toHaveLength(1);
  });

  test("somebody who fills it in later that day gets a message too", async () => {
    addBirthday(MEMBER_ID);
    await round();
    expect(dueSoon()).toBeGreaterThan(9 * 60_000);
    addBirthday(OTHER_ID);
    await round();
    expect(textsIn(general)).toHaveLength(2);
    expect(textsIn(general)[1]).toContain(`<@${OTHER_ID}>`);
    expect(textsIn(general)[1]).not.toContain(MEMBER_ID);
  });

  test("somebody who left isn't named, and their birthday goes", async () => {
    addBirthday(GONE);
    await round();
    expect(postsIn(general)).toEqual([]);
    expect(birthdays()).toEqual([]);
    expect(post()).toMatchObject({ posts: 0, claimed_at: null });
  });

  test("nobody is gone when Discord doesn't say who is there", async () => {
    addBirthday(MEMBER_ID);
    bot.discordAnswers.with = (method, path) => (method === "GET" && path.includes("/members/") ? fault() : null);
    guild().members.cache.delete(MEMBER_ID);
    await round();
    expect(birthdays()).toHaveLength(1);
    expect(postsIn(general)).toEqual([]);
    expect(bot.reported.map(({ area }) => area)).toEqual(["discord-bot birthdays"]);
  });

  test("notifies nobody when the streamer switched that off", async () => {
    settings().birthday_ping = false;
    addBirthday(MEMBER_ID);
    await round();
    expect(postsIn(general)[0]!.body).toMatchObject({ allowed_mentions: { parse: [], users: [] } });
  });

  test("asks for the role once the message is up, for one day", async () => {
    settings().birthday_role_id = memberRole;
    addBirthday(MEMBER_ID);
    await round();
    expect(grants()).toMatchObject([{ guild_id: GUILD, discord_user_id: MEMBER_ID, role_id: memberRole, state: "give", source_key: `birthday:${GUILD}:${MEMBER_ID}:2027` }]);
    const hours = (Date.parse(String(grants()[0]!.expires_at)) - Date.now()) / 3_600_000;
    expect(hours).toBeCloseTo(24, 1);
  });

  test("starts the workflows, with the Twitch account they connected", async () => {
    addWorkflow(GUILD, "discord.member_birthday", { serverId: GUILD });
    rowsOf("integrations_twitch").push({ user_id: ACCOUNT, twitch_user_id: "streamer" });
    await save(GUILD);
    addBirthday(MEMBER_ID);
    await round();
    expect(events()).toMatchObject([{ type: "discord.member_birthday", id: `birthday-${GUILD}-${MEMBER_ID}-2027`, data: { member: { id: MEMBER_ID }, user: null } }]);
  });
});

describe("when it doesn't work", () => {
  beforeEach(() => {
    claimsOf("birthdays");
    addBirthday(MEMBER_ID);
  });

  test("tells the streamer what is wrong, and posts it later that day", async () => {
    settings().birthday_channel_id = null;
    await round();
    expect(problems()).toEqual([["birthdays", "no_birthday_channel"]]);
    expect(birthdays()[0]!.celebrated_year).toBeNull();
    expect(post()).toMatchObject({ claimed_at: null, first_tried_at: null });
    expect(dueSoon()).toBeGreaterThan(9 * 60_000);

    settings().birthday_channel_id = general;
    dropServerCaches(GUILD);
    await round();
    expect(postsIn(general)).toHaveLength(1);
    expect(problems()).toEqual([]);
  });

  test("a permission that is gone is a problem, also before it is anybody's birthday", async () => {
    takeFromBot(GUILD, PermissionFlagsBits.SendMessages);
    await checkBirthdays(guild());
    expect(problems()).toEqual([["birthdays", "missing_permission"]]);
    await round();
    expect(postsIn(general)).toEqual([]);
    expect(problems()).toEqual([["birthdays", "missing_permission"]]);
  });

  test("Discord says no to the message itself", async () => {
    messageAnswers.with = (method) => (method === "POST" ? refusal(400, 50035) : null);
    await round();
    expect(problems()).toEqual([["birthdays", "message_refused"]]);
    expect(post()).toMatchObject({ first_tried_at: null });
  });

  test("an answer that got lost is asked for again, and the message is there once", async () => {
    // Discord has the message, and never says so.
    const usual = bot.discordAnswers.with!;
    let lost = 0;
    bot.discordAnswers.with = (method, path) => {
      const answer = usual(method, path);
      return method === "POST" && path.endsWith("/messages") && lost++ < 10 ? fault() : answer;
    };
    await round();
    expect(post().claimed_at).toBeNull();
    expect(post().first_tried_at).toBeString();
    bot.discordAnswers.with = usual;
    await round();
    expect(postsIn(general)).toHaveLength(1);
    expect(birthdays()[0]!.celebrated_year).toBe(2027);
  });

  test("after a few minutes without an answer it counts as posted, and the streamer hears about it", async () => {
    post().first_tried_at = new Date(Date.now() - 4 * 60_000).toISOString();
    settings().birthday_role_id = memberRole;
    dropServerCaches(GUILD);
    await round();
    expect(postsIn(general)).toEqual([]);
    expect(birthdays()[0]!.celebrated_year).toBe(2027);
    // It is still their day.
    expect(grants()).toHaveLength(1);
    expect(problems()).toEqual([["birthdays", "birthday_not_sent"]]);
  });

  test("waits while the server has an outage or no plan", async () => {
    guild().available = false;
    await round();
    expect(postsIn(general)).toEqual([]);
    expect(dueSoon()).toBeLessThanOrEqual(20_000);
    expect(problems()).toEqual([]);
  });
});

describe("server birthdays", () => {
  test("names who joined whole years ago, and pings nobody", async () => {
    claimsOf("server_birthdays");
    const joined: Record<string, string> = { [MEMBER_ID]: "2024-05-03T12:00:00Z", [OTHER_ID]: "2026-05-03T12:00:00Z", [OWNER_ID]: "2027-05-03T08:00:00Z", [bot.BOT_ID]: "2024-05-03T12:00:00Z" };
    const list = Object.entries(joined).map(([id, joined_at]) => ({ ...bot.memberPayload(GUILD, id), joined_at }));
    bot.discordAnswers.with = ((usual) => (method: string, path: string) =>
      method === "GET" && path.startsWith(`/guilds/${GUILD}/members?`) ? Response.json(path.includes("after=0") ? list : []) : (usual?.(method, path) ?? null))(bot.discordAnswers.with);
    await round();
    expect(textsIn(general)).toEqual(["• **user-2**: 3 years in this server\n• **user-3**: 1 year in this server"]);
    expect(postsIn(general)[0]!.body).toMatchObject({ allowed_mentions: { parse: [], users: [] } });
    expect(post()).toMatchObject({ posts: 1, next_try_at: null });
    expect(birthdays()).toEqual([]);
  });

  test("says nothing on a day without any", async () => {
    claimsOf("server_birthdays");
    await round();
    expect(postsIn(general)).toEqual([]);
    expect(post()).toMatchObject({ posts: 0, next_try_at: null });
  });
});

describe("the test button of the dashboard", () => {
  test("posts it as if it is their birthday, and changes nothing else", async () => {
    settings().birthdays_enabled = false;
    settings().birthday_role_id = memberRole;
    expect(await testBirthday(guild(), "account", MEMBER_ID)).toEqual({ channelId: general });
    await testBirthday(guild(), "account", GONE);
    expect(textsIn(general)[0]).toContain(`<@${MEMBER_ID}>`);
    expect(textsIn(general)[1]).toContain(`<@${bot.BOT_ID}>`);
    expect(postsIn(general)[0]!.body).toMatchObject({ allowed_mentions: { parse: [], users: [] } });
    expect(grants()).toEqual([]);
  });

  test("says what to do when it can't", async () => {
    settings().birthday_channel_id = null;
    expect(testBirthday(guild(), "account", MEMBER_ID)).rejects.toThrow("Pick a channel for the birthday message and save it first.");
    await bot.settle();
    settings().birthday_channel_id = general;
    takeFromBot(GUILD, PermissionFlagsBits.SendMessages);
    expect(testBirthday(guild(), "account", MEMBER_ID)).rejects.toThrow("The bot can't post in that channel.");
  });
});
