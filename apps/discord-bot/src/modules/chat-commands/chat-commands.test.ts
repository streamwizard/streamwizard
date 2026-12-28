import { beforeEach, describe, expect, mock, test } from "bun:test";
import { type CommandInput, CommandSchema, commandToRow, defaultCommand } from "@repo/commands/schema";
import * as bot from "@/test/fake-bot";
import { functions, outage, reads, rowsOf, type Row, writes } from "@/test/fake-database";
import { accountOf, addServer, addWorkflow, channelOf, command as slashOf, events, limitCommands, queued, redis, save } from "@/modules/workflows/test-support";

// The real bot, with Discord, Twitch and the database in memory.

Object.assign(process.env, { TWITCH_CLIENT_ID: "test", TWITCH_CLIENT_SECRET: "test", TOKEN_ENCRYPTION_KEY: "test" });

const twitch = { moderators: [] as string[], follows: {} as Record<string, string>, isAway: false, takesMs: 0 };
const ask = async <T>(answer: () => T): Promise<T> => {
  if (twitch.takesMs) await Bun.sleep(twitch.takesMs);
  if (twitch.isAway) throw new Error("Twitch is away");
  return answer();
};
mock.module("@repo/twitch-api", () => ({
  TwitchApi: class {
    channels = { getChannelInformation: () => ask(() => ({ broadcaster_name: "Koala", title: "Hi", game_name: "Chess" })) };
    followers = { getFollowInfo: (id: string) => ask(() => (twitch.follows[id] ? { followed_at: twitch.follows[id] } : null)) };
    moderation = { getModeratorsAmong: (ids: string[]) => ask(() => ids.filter((id) => twitch.moderators.includes(id))) };
  },
}));

const client = await bot.startBot();
const { wantedCommands } = await import("@/modules/commands/wanted");
const { TRY_AGAIN, TRY_LATER } = await import("@/modules/interactions/answers");
const { getServerAccess } = await import("@/modules/servers/access");
const { startWorkflows } = await import("@/modules/workflows/jobs");
const { resetLimits } = await import("@/modules/workflows/limits");
const { resetTold } = await import("./answer");
startWorkflows(client);

const CONNECT = "Connect your Twitch account to use this.";
let server: string;
let made = 0;

beforeEach(() => {
  bot.resetBot();
  queued.length = 0;
  redis.is = "fine";
  resetLimits();
  resetTold();
  Object.assign(twitch, { moderators: [], follows: {}, isAway: false, takesMs: 0 });
  server = addServer();
  limitCommands(10);
});

const open = { globalSeconds: 0, userSeconds: 0 };
function add(settings: Partial<CommandInput>, guildId = server): string {
  const id = `command-${++made}`;
  const values = CommandSchema.parse({ names: ["hi"], answer: "Hi {{ event.name }}", cooldown: open, ...settings });
  rowsOf("chat_commands").push({ ...commandToRow(values), id, user_id: accountOf(guildId) });
  return id;
}
const saved = () => save(server);
const slashes = async (guildId = server) => {
  const own = new Set(client.commands.map(({ data }) => data.name));
  return (await wantedCommands(client, guildId, await getServerAccess(guildId))).map(({ name }) => name).filter((name) => !own.has(name));
};
const link = (discordId = bot.MEMBER_ID, twitchId = "4242") => {
  rowsOf("discord_viewer_links").push({ discord_user_id: discordId, twitch_user_id: twitchId, twitch_login: "koala_fan", twitch_display_name: "Koala_Fan" });
  rowsOf("discord_server_viewers").push({ guild_id: server, discord_user_id: discordId });
};

type Body = { content?: string; components?: unknown[]; flags?: number; allowed_mentions?: Row };
/** What the bot wrote in a channel. */
const said = (): Body[] => bot.sent.filter(({ method, path }) => method === "POST" && path.startsWith("/channels/")).map(({ body }) => body as Body);
/** Each first answer to a slash command. */
const replies = (): Body[] => bot.sent.filter(({ path }) => path.startsWith("/interactions/")).map(({ body }) => (body as { data?: Body }).data ?? {});
async function type(content: string, patch: Row = {}): Promise<(string | undefined)[]> {
  bot.sent.length = 0;
  bot.gateway("MESSAGE_CREATE", bot.messagePayload(server, content, patch));
  await bot.settle();
  return said().map((body) => body.content);
}
async function use(name: string, text?: string): Promise<Body[]> {
  bot.sent.length = 0;
  bot.useCommand(server, name, text === undefined ? [] : [{ name: "text", type: 3, value: text }]);
  await bot.settle();
  return replies();
}

describe("one command, two ways", () => {
  test("/hi and !hi give the same answer, and nobody is pinged", async () => {
    add({ answer: "Hi {{ event.name }}, @everyone {{ event.text }}" });
    await saved();
    expect(await type("!hi you")).toEqual(["Hi user-2, @everyone you"]);
    expect(said()[0]?.allowed_mentions).toEqual({ parse: [], replied_user: false });
    const [reply] = await use("hi", "you");
    expect(reply).toMatchObject({ content: "Hi user-2, @everyone you", allowed_mentions: { parse: [] } });
    expect(reply?.flags ?? 0).toBe(0);
  });

  test("another name works with ! only", async () => {
    add({ names: ["socials", "links"] });
    await saved();
    expect(await slashes()).toEqual(["socials"]);
    expect(await type("!links")).toEqual(["Hi user-2"]);
  });

  test("what is off, for Twitch only, or of another streamer isn't there", async () => {
    add({ names: ["off"], enabled: false });
    add({ names: ["twitch"], onDiscord: false });
    add({ names: ["theirs"] }, addServer());
    await saved();
    expect(await slashes()).toEqual([]);
    for (const name of ["off", "twitch", "theirs"]) expect(await type(`!${name}`)).toEqual([]);
  });

  test("a bot, a webhook and a normal message get nothing, and a normal message asks nothing", async () => {
    add({});
    await saved();
    expect(await type("!hi", { webhook_id: "1" })).toEqual([]);
    expect(await type("!hi", { author: { id: bot.BOT_ID, username: "bot", discriminator: "0", avatar: null, bot: true } })).toEqual([]);
    reads.length = 0;
    expect(await type("hi there")).toEqual([]);
    expect(reads).not.toContain("chat_commands");
  });
});

describe("slash commands next to workflows", () => {
  test("a workflow keeps its name, and both together stay under the plan", async () => {
    limitCommands(3);
    addWorkflow(server, "discord.command_used", slashOf("vote", { reply: "Voted" }));
    for (const name of ["vote", "clips", "a", "b", "c"]) add({ names: [name], answer: `I am ${name}` });
    await saved();
    expect(await slashes()).toEqual(["vote", "a", "b"]);
    expect((await use("vote"))[0]?.content).toBe("Voted");
    expect((await use("a"))[0]?.content).toBe("I am a");
    expect(await type("!c")).toEqual(["I am c"]);
  });

  test("a database that is away keeps the commands, and says try again", async () => {
    add({});
    await saved();
    outage.of = (name) => name === "chat_commands";
    await expect(slashes()).rejects.toThrow();
    expect((await use("hi"))[0]?.content).toBe(TRY_AGAIN);
  });
});

describe("who can use it", () => {
  test("one of the Discord roles", async () => {
    add({ discordWho: { everyone: false, roleIds: [bot.idsIn(server).memberRole] } });
    await saved();
    expect(await type("!hi")).toEqual([]);
    expect((await use("hi"))[0]).toMatchObject({ content: "You can't use this command.", flags: 64 });
    const withRole = { member: bot.memberPayload(server, bot.MEMBER_ID, { roles: [bot.idsIn(server).memberRole] }) };
    expect(await type("!hi", withRole)).toEqual(["Hi user-2"]);
  });

  test("a Twitch moderator, through the connected account", async () => {
    add({ discordWho: { everyone: false, twitchRoles: ["moderator"] } });
    await saved();
    expect((await use("hi"))[0]).toMatchObject({ content: CONNECT, flags: 64 });
    link();
    expect((await use("hi"))[0]?.content).toBe("You can't use this command.");
    link(bot.OTHER_ID, "777");
    twitch.moderators = ["777"];
    expect(await type("!hi", { author: { id: bot.OTHER_ID, username: "other", discriminator: "0", avatar: null }, member: bot.memberPayload(server, bot.OTHER_ID) })).toEqual(["Hi user-3"]);
  });
});

describe("a command that needs a Twitch account", () => {
  const points = { answer: "{{ event.twitch_name }}: {{ viewer.points }}", counts: { scope: "viewer", key: "points", by: 1 } } as const;

  test("not connected: a button to do that, and nothing counts", async () => {
    add(points);
    await saved();
    writes.length = 0;
    const [reply] = await use("hi");
    expect(reply).toMatchObject({ content: CONNECT, flags: 64 });
    expect(JSON.stringify(reply?.components)).toContain("https://streamwizard.test/discord/link");
    expect(writes.filter((line) => line.includes("viewer_state"))).toEqual([]);
  });

  test("with ! it says so once, not every time", async () => {
    add(points);
    await saved();
    expect(await type("!hi")).toEqual([CONNECT]);
    expect(await type("!hi")).toEqual([]);
  });

  test("connected: it counts for the Twitch account", async () => {
    const asked: Row[] = [];
    functions.apply_viewer_state_op = (args) => (asked.push(args), { key: "points", viewer_id: args.p_viewer_id, viewer_name: null, value: 11, exists: true, updated_at: null });
    add(points);
    await saved();
    link();
    expect((await use("hi"))[0]?.content).toBe("Koala_Fan: 11");
    expect(asked[0]).toMatchObject({ p_op: "increment", p_viewer_id: "4242", p_viewer_name: "Koala_Fan" });
  });

  test("a default command asks for it as well", async () => {
    rowsOf("chat_commands").push({ ...commandToRow({ ...defaultCommand("followage"), enabled: true, onDiscord: true, cooldown: open }), id: "followage", user_id: accountOf(server) });
    await saved();
    expect((await use("followage"))[0]?.content).toBe(CONNECT);
    link();
    expect((await use("followage"))[0]?.content).toBe("user-2 doesn't follow Koala yet.");
  });
});

describe("a command that starts a workflow", () => {
  const starts = (settings: Partial<CommandInput> = {}, patch: Row = {}) => {
    const workflowId = addWorkflow(server, "command.used", {}, { name: "Hype", ...patch });
    add({ names: ["hype"], answer: null, startsWorkflow: true, workflowId, ...settings });
    return workflowId;
  };

  test("with / and with !, once each, and it needs no answer or Twitch account", async () => {
    const workflowId = starts();
    await saved();
    expect((await use("hype", "let's go"))[0]).toMatchObject({ content: "Got it.", flags: 64 });
    expect(await type("!hype now")).toEqual([]);
    const about = { workflowId, platform: "discord", command: "hype", name: "user-2", user: null, messageId: null };
    expect(events()).toMatchObject([
      { type: "command.used", provider: "discord", broadcasterId: channelOf(accountOf(server)), data: { ...about, text: "let's go", server: { id: server }, member: { id: bot.MEMBER_ID } } },
      { data: { ...about, text: "now" } },
    ]);
  });

  test("it can say something too, and knows who connected Twitch", async () => {
    starts({ answer: "Here we go, {{ event.name }}" });
    await saved();
    link();
    expect(await type("!hype")).toEqual(["Here we go, user-2"]);
    expect(events()).toMatchObject([{ data: { user: { id: "4242", login: "koala_fan", name: "Koala_Fan" } } }]);
  });

  test("somebody who may not use it starts nothing", async () => {
    starts({ discordWho: { everyone: false, roleIds: [bot.idsIn(server).memberRole] } });
    await saved();
    expect((await use("hype"))[0]?.content).toBe("You can't use this command.");
    expect(queued).toEqual([]);
  });

  test("one whose workflow is off or gone isn't there", async () => {
    starts({}, { enabled: false });
    add({ names: ["gone"], answer: null, startsWorkflow: true, enabled: false });
    await saved();
    expect(await slashes()).toEqual([]);
    expect(await type("!hype")).toEqual([]);
    expect(queued).toEqual([]);
  });

  test("when the engine can't take it, it says try again instead of its answer", async () => {
    starts({ answer: "Here we go" });
    await saved();
    redis.is = "away";
    expect((await use("hype"))[0]).toMatchObject({ content: TRY_LATER, flags: 64 });
    expect(await type("!hype")).toEqual([TRY_LATER]);
    expect(await type("!hype")).toEqual([]);
  });
});

describe("Twitch is away or slow", () => {
  test("away is try again later, never a no", async () => {
    add({ discordWho: { everyone: false, twitchRoles: ["moderator"] } });
    await saved();
    link();
    twitch.isAway = true;
    expect((await use("hi"))[0]).toMatchObject({ content: TRY_LATER, flags: 64 });
    expect(await type("!hi")).toEqual([TRY_LATER]);
    expect(await type("!hi")).toEqual([]);
    expect(bot.reported).toHaveLength(1);
  });

  test("slow gets a sign of life first, and then the answer", async () => {
    add({ answer: "{{ event.title }}" });
    await saved();
    twitch.takesMs = 2_300;
    bot.sent.length = 0;
    bot.useCommand(server, "hi");
    await Bun.sleep(2_600);
    await bot.settle();
    expect(bot.sent.map(({ body }) => (body as { type?: number }).type)).toEqual([5, undefined]);
    expect((bot.sent[1]?.body as Body).content).toBe("Hi");
  });
});
