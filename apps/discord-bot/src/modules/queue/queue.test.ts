import { beforeEach, describe, expect, mock, test } from "bun:test";
import { PermissionFlagsBits } from "discord.js";
import { type CommandInput, CommandSchema, commandToRow } from "@repo/commands/schema";
import * as bot from "@/test/fake-bot";
import { functions, outage, rowsOf, type Row } from "@/test/fake-database";
import { messageAnswers, posted, refusal, resetMessages, takeFromBot, textsIn } from "@/test/fake-messages";
import { accountOf, addServer, limitCommands, save } from "@/modules/workflows/test-support";

// The real bot, with Discord, Twitch and the database in memory. What the
// database functions decide is in supabase/tests/database/viewer_queue.test.sql.

Object.assign(process.env, { TWITCH_CLIENT_ID: "test", TWITCH_CLIENT_SECRET: "test", TOKEN_ENCRYPTION_KEY: "test" });
const twitch = { asked: 0, isAway: false };
mock.module("@repo/twitch-api", () => ({
  TwitchApi: class {
    subscriptions = {
      getViewerSubscriptionTier: async () => {
        twitch.asked++;
        if (twitch.isAway) throw new Error("Twitch is away");
        return "1000";
      },
    };
  },
}));

const client = await bot.startBot();
const { TRY_LATER } = await import("@/modules/interactions/answers");
const { resetLimits } = await import("@/modules/workflows/limits");
const { startWorkflows } = await import("@/modules/workflows/jobs");
const { cardText, drawOldCards, placeQueueCard } = await import("./card");
const { tellTurns } = await import("./turns");
startWorkflows(client);

let server: string;
let made = 0;
/** What the database was asked, and what it says next. */
const joins: Row[] = [];
const leaves: Row[] = [];
let outcome: Row = { outcome: "joined", place: 3 };
let isIn = true;

beforeEach(async () => {
  bot.resetBot();
  resetMessages();
  resetLimits();
  joins.length = 0;
  leaves.length = 0;
  [outcome, isIn] = [{ outcome: "joined", place: 3 }, true];
  Object.assign(twitch, { asked: 0, isAway: false });
  server = addServer();
  limitCommands(10);
  functions.join_viewer_queue = (args) => (joins.push(args), [outcome]);
  functions.leave_viewer_queue = (args) => (leaves.push(args), isIn);
  functions.waiting_in_queue = () => [];
  await bot.settle();
});

const queue = (row: Row = {}) =>
  rowsOf("viewer_queues").push({ user_id: accountOf(server), players_per_game: 4, is_open: true, round: 0, subs_first: false, updated_at: "2027-01-01T00:00:00Z", ...row });
async function addCommand(id: "join" | "leave" | "queue", settings: Partial<CommandInput> = {}): Promise<void> {
  const values = CommandSchema.parse({ names: [id], builtin: id, answer: null, onDiscord: true, cooldown: { globalSeconds: 0, userSeconds: 0 }, ...settings });
  rowsOf("chat_commands").push({ ...commandToRow(values), id: `command-${++made}`, user_id: accountOf(server) });
  await save(server);
  bot.sent.length = 0;
}
type Reply = { type: number; data: { content?: string; flags?: number; custom_id?: string; components?: unknown[] } };
async function repliesTo(does: () => void): Promise<Reply[]> {
  bot.sent.length = 0;
  does();
  await bot.settle();
  return bot.sent.filter(({ path }) => path.startsWith("/interactions/")).map(({ body }) => body as Reply);
}
const press = async (id: string) => (await repliesTo(() => bot.pressButton(server, id)))[0]!;
const onlyForThem = 64;
const FORM = 9;

describe("joining", () => {
  test("with /join, and only they see it", async () => {
    await addCommand("join");
    const [reply] = await repliesTo(() => bot.useCommand(server, "join"));
    expect(reply?.data).toMatchObject({ content: "You're in, number 3. You get a message when it's your turn.", flags: onlyForThem });
    expect(joins).toMatchObject([{ p_user_id: accountOf(server), p_twitch_user_id: null, p_discord_user_id: bot.MEMBER_ID, p_guild_id: server, p_name: "user-2", p_game_name: null, p_is_subscriber: null }]);
  });

  test("with the button, also while /join is off", async () => {
    expect((await press("queue:join")).data).toMatchObject({ content: expect.stringContaining("You're in"), flags: onlyForThem });
    await addCommand("join", { enabled: false });
    await press("queue:join");
    expect(joins).toHaveLength(2);
  });

  test("the button asks who may join the way /join does", async () => {
    await addCommand("join", { discordWho: { everyone: false, roleIds: ["123"], twitchRoles: [] } });
    expect((await press("queue:join")).data.content).toBe("You can't use this command.");
    expect(joins).toEqual([]);
  });

  test.each([
    ["already", "You're already in, number 3."],
    ["closed", "The queue is closed right now."],
    ["full", "The queue is full. Try again later."],
  ])("%s", async (name, text) => {
    outcome = { outcome: name, place: 3 };
    expect((await press("queue:join")).data.content).toBe(text);
  });

  test("asks their name in the game when the streamer wants it", async () => {
    outcome = { outcome: "needs_name", place: null };
    expect(await press("queue:join")).toMatchObject({ type: FORM, data: { custom_id: "queue:name" } });
    outcome = { outcome: "joined", place: 1 };
    const [reply] = await repliesTo(() => bot.submitForm(server, "queue:name", { name: "  Anna   Plays " }));
    expect(reply?.data.content).toStartWith("You're in, number 1");
    expect(joins.at(-1)).toMatchObject({ p_game_name: "Anna Plays" });
  });

  test("an empty name is asked again, with a button", async () => {
    outcome = { outcome: "needs_name", place: null };
    const [reply] = await repliesTo(() => bot.submitForm(server, "queue:name", { name: "   " }));
    expect(reply?.data).toMatchObject({ content: "First say what your name is in the game.", components: [{ components: [{ custom_id: "queue:join" }] }] });
  });

  test("Twitch is only asked who subscribes when they go first, and they get in without its answer", async () => {
    rowsOf("discord_viewer_links").push({ discord_user_id: bot.MEMBER_ID, twitch_user_id: "4242", twitch_login: "koala", twitch_display_name: "Koala" });
    rowsOf("discord_server_viewers").push({ guild_id: server, discord_user_id: bot.MEMBER_ID });
    queue();
    await press("queue:join");
    expect(twitch.asked).toBe(0);
    rowsOf("viewer_queues")[0]!.subs_first = true;
    twitch.isAway = true;
    await press("queue:join");
    twitch.isAway = false;
    await press("queue:join");
    expect(joins.map((args) => args.p_is_subscriber)).toEqual([null, null, true]);
  });

  test("a database that is away isn't a no", async () => {
    outage.of = (name) => name === "join_viewer_queue";
    expect((await press("queue:join")).data.content).toBe(TRY_LATER);
  });
});

test("leaving, with /leave and with the button", async () => {
  await addCommand("leave");
  expect((await repliesTo(() => bot.useCommand(server, "leave")))[0]?.data).toMatchObject({ content: "You're out of the queue.", flags: onlyForThem });
  isIn = false;
  expect((await press("queue:leave")).data.content).toBe("You weren't in the queue.");
  expect(leaves).toEqual(Array(2).fill({ p_user_id: accountOf(server), p_discord_user_id: bot.MEMBER_ID }));
});

describe("the card", () => {
  const people = (count: number) => Array.from({ length: count }, (_, index) => ({ name: `P${index + 1}` }));

  test("says who plays and who is next", () => {
    expect(cardText({ queue: { is_open: true }, playing: [], waiting: [] })).toBe("## Play along\nThe queue is open. Press Join to get in.\n\nNobody waits yet.");
    expect(cardText({ queue: { is_open: false }, playing: people(2), waiting: people(1) })).toBe("## Play along\nThe queue is closed right now.\n\n**Playing now**\nP1 and P2\n\n**Next up**\n1. P1");
    expect(cardText({ queue: { is_open: true }, playing: [], waiting: people(12) })).toEndWith("10. P10\nand 2 more");
  });

  test("a name is only ever a name, and the longest card fits in a message", () => {
    expect(cardText({ queue: { is_open: true }, playing: [], waiting: [{ name: "**@everyone** <@123>" }] })).not.toMatch(/ \*\*|@everyone|<@123>/);
    const long = Array(50).fill({ name: "*".repeat(100) });
    expect(cardText({ queue: { is_open: true }, playing: long, waiting: long }).length).toBeLessThan(2000);
  });

  const old = () => {
    const [card] = rowsOf("discord_queue_cards");
    functions.claim_discord_queue_cards = () => (card ? [{ guild_id: server, user_id: accountOf(server), channel_id: card.channel_id, message_id: card.message_id }] : []);
  };
  const general = () => bot.idsIn(server).general;
  const guild = () => client.guilds.cache.get(server)!;
  const errors: unknown[] = [];
  const draw = async () => {
    old();
    errors.length = 0;
    await drawOldCards(client, (error) => errors.push(error));
  };

  test("isn't posted in a channel the bot can't see, and doesn't name it", async () => {
    queue();
    bot.gateway("GUILD_ROLE_UPDATE", { guild_id: server, role: bot.rolePayload(server, 0n) });
    takeFromBot(server, PermissionFlagsBits.ViewChannel);
    await expect(placeQueueCard(guild(), general())).rejects.toThrow("The bot can't see that channel. Give it View Channel there.");
    expect(posted).toEqual([]);
  });

  test("is posted once, drawn again in place, and taken away", async () => {
    queue();
    const place = await placeQueueCard(guild(), general());
    expect(await placeQueueCard(guild(), general())).toEqual(place);
    expect(posted).toHaveLength(1);
    expect(posted[0]!.body).toMatchObject({ allowed_mentions: { parse: [] }, components: [{ components: [{ custom_id: "queue:join", disabled: false }, { custom_id: "queue:leave", disabled: false }] }] });

    functions.waiting_in_queue = () => [{ id: "e1", twitch_user_id: null, discord_user_id: "7", name: "Anna", game_name: null, games_played: 0, place: 1 }];
    await draw();
    expect(posted[0]!.body.content).toContain("1. Anna");
    expect(rowsOf("discord_queue_cards")).toMatchObject([{ guild_id: server, channel_id: general(), shows: "2027-01-01T00:00:00Z" }]);

    await placeQueueCard(guild(), null);
    expect([posted, rowsOf("discord_queue_cards")]).toEqual([[], []]);
  });

  test("nobody can press Join on a closed one", async () => {
    await placeQueueCard(guild(), general());
    expect(posted[0]!.body).toMatchObject({ components: [{ components: [{ disabled: true }, { disabled: true }] }] });
  });

  test("one that somebody deleted is forgotten, and one the bot can't change waits", async () => {
    queue();
    await placeQueueCard(guild(), general());
    messageAnswers.with = (method) => (method === "PATCH" ? refusal(403, 50013) : null);
    await draw();
    const [card] = rowsOf("discord_queue_cards");
    expect(new Date(String(card?.draw_after)).getTime()).toBeGreaterThan(Date.now() + 4 * 60_000);
    messageAnswers.with = null;
    posted.length = 0;
    await draw();
    expect([rowsOf("discord_queue_cards"), errors]).toEqual([[], []]);
  });

  test("when Discord is away it stays an old one", async () => {
    queue();
    await placeQueueCard(guild(), general());
    messageAnswers.with = (method) => (method === "PATCH" ? refusal(401, 0) : null);
    await draw();
    expect([errors.length, rowsOf("discord_queue_cards")[0]?.shows]).toEqual([1, null]);
  });
});

describe("somebody's turn", () => {
  const turn = (...people: string[]) => void (functions.claim_discord_queue_turns = () => people.map((id) => ({ user_id: accountOf(server), guild_id: server, discord_user_id: id })));
  /** Discord gives everybody a private channel with their own id, and who isn't in `open` takes no messages there. */
  const privately = (...open: string[]) =>
    void (messageAnswers.with = (method, path, body) => {
      if (path === "/users/@me/channels") return Response.json({ id: String((body as Row).recipient_id), type: 1, recipients: [] });
      const id = /^\/channels\/(\d+)\/messages$/.exec(path)?.[1];
      return method === "POST" && id && [bot.MEMBER_ID, bot.OTHER_ID].includes(id) && !open.includes(id) ? refusal(403, 50007) : null;
    });
  const run = () => tellTurns(client, (error) => { throw error; });

  test("is a private message", async () => {
    turn(bot.MEMBER_ID);
    privately(bot.MEMBER_ID);
    await run();
    expect(posted.map(({ channelId, body }) => [channelId, body.content])).toEqual([[bot.MEMBER_ID, expect.stringMatching(/^It's your turn to play in \*\*Server \d\*\*\. Get ready!$/)]]);
  });

  test("who takes none is told under the card, and only they are pinged", async () => {
    const { general } = bot.idsIn(server);
    rowsOf("discord_queue_cards").push({ guild_id: server, channel_id: general, message_id: "1" });
    turn(bot.MEMBER_ID, bot.OTHER_ID);
    privately(bot.MEMBER_ID);
    await run();
    expect(posted.filter(({ channelId }) => channelId === general)).toMatchObject([{ body: { content: `<@${bot.OTHER_ID}> It's your turn. Get ready!`, allowed_mentions: { users: [bot.OTHER_ID] } } }]);
    expect(textsIn(bot.MEMBER_ID)).toHaveLength(1);
  });

  test.each([
    ["Discord has a fault there", () => bot.gateway("GUILD_DELETE", { id: server, unavailable: true })],
    [
      "the bot only just started and knows nothing but its id",
      () => {
        client.guilds.cache.delete(server);
        bot.gateway("READY", { user: { id: bot.BOT_ID, username: "bot", discriminator: "0" }, guilds: [{ id: server, unavailable: true }], application: { id: bot.BOT_ID, flags: 0 } });
      },
    ],
  ])("is told while the server is away: %s", async (_why, goAway) => {
    turn(bot.MEMBER_ID);
    privately(bot.MEMBER_ID);
    goAway();
    expect(client.guilds.cache.get(server)?.available).toBe(false);
    await run();
    expect(posted.map(({ channelId, body }) => [channelId, body.content])).toEqual([[bot.MEMBER_ID, `It's your turn to play in **Server ${server.slice(-1)}**. Get ready!`]]);
  });

  test("isn't told in a server that has ended", async () => {
    const ended = addServer({ has_plan: false });
    functions.claim_discord_queue_turns = () => [{ user_id: accountOf(ended), guild_id: ended, discord_user_id: bot.MEMBER_ID }];
    privately(bot.MEMBER_ID);
    await run();
    expect(posted).toEqual([]);
  });

  test("without a card there is nowhere else to say it", async () => {
    turn(bot.OTHER_ID);
    privately();
    await run();
    expect(posted).toEqual([]);
  });
});
