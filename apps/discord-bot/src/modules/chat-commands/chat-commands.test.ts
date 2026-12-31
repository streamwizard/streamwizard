import { beforeEach, describe, expect, mock, spyOn, test } from "bun:test";
import { type CommandInput, CommandSchema, commandToRow } from "@repo/commands/schema";
import * as bot from "@/test/fake-bot";
import { functions, outage, reads, rowsOf, type Row } from "@/test/fake-database";
import { accountOf, addServer, addWorkflow, answered, answersTo, channelOf, command as slashOf, events, limitCommands, queued, redis, save } from "@/modules/workflows/test-support";

// The real bot, with Discord, Twitch and the database in memory.

Object.assign(process.env, { TWITCH_CLIENT_ID: "test", TWITCH_CLIENT_SECRET: "test", TOKEN_ENCRYPTION_KEY: "test" });

const twitch = { moderators: [] as string[], isAway: false, takesMs: 0 };
const ask = async <T>(answer: () => T): Promise<T> => {
  if (twitch.takesMs) await Bun.sleep(twitch.takesMs);
  if (twitch.isAway) throw new Error("Twitch is away");
  return answer();
};
mock.module("@repo/twitch-api", () => ({
  TwitchApi: class {
    moderation = { getModeratorsAmong: (ids: string[]) => ask(() => ids.filter((id) => twitch.moderators.includes(id))) };
  },
}));

const client = await bot.startBot();
const { wantedCommands } = await import("@/modules/commands/wanted");
const { TRY_AGAIN, TRY_LATER } = await import("@/modules/interactions/answers");
const { getServerAccess } = await import("@/modules/servers/access");
const { startWorkflows } = await import("@/modules/workflows/jobs");
const { resetLimits } = await import("@/modules/workflows/limits");
const { commandUses } = await import("./uses");
startWorkflows(client);

/** The bot waits this long for a workflow's answer. Here until a test says so. */
const THINKING_MS = 5_000;
const thinking: (() => void)[] = [];
const sleep = Bun.sleep;
spyOn(Bun, "sleep").mockImplementation((ms) => (ms === THINKING_MS ? new Promise((resolve) => thinking.push(resolve)) : sleep(ms as number)));

const CONNECT = "Connect your Twitch account to use this.";
let server: string;
let made = 0;

beforeEach(() => {
  bot.resetBot();
  queued.length = 0;
  thinking.length = 0;
  answered.clear();
  redis.is = "fine";
  resetLimits();
  Object.assign(twitch, { moderators: [], isAway: false, takesMs: 0 });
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
/** Each first answer to a slash command. */
const replies = (): Body[] => bot.sent.filter(({ path }) => path.startsWith("/interactions/")).map(({ body }) => (body as { data?: Body }).data ?? {});
async function use(name: string, text?: string, patch: Row = {}): Promise<Body[]> {
  bot.sent.length = 0;
  bot.useCommand(server, name, text === undefined ? [] : [{ name: "text", type: 3, value: text }], patch);
  await bot.settle();
  return replies();
}

describe("a command", () => {
  test("gives its answer, and nobody is pinged", async () => {
    add({ answer: "Hi {{ event.name }}, @everyone {{ event.text }}" });
    await saved();
    const [reply] = await use("hi", "you");
    expect(reply).toMatchObject({ content: "Hi user-2, @everyone you", allowed_mentions: { parse: [] } });
    expect(reply?.flags ?? 0).toBe(0);
  });

  test("only its first name is there", async () => {
    add({ names: ["socials", "links"] });
    await saved();
    expect(await slashes()).toEqual(["socials"]);
  });

  test("/commands lists the ones that have a /", async () => {
    limitCommands(2);
    add({ names: ["commands"], builtin: "commands", answer: null });
    for (const name of ["a", "full"]) add({ names: [name] });
    await saved();
    expect((await use("commands"))[0]?.content).toBe("You can use: /commands /a");
  });

  test("what is off, for Twitch only, or of another streamer isn't there", async () => {
    add({ names: ["off"], enabled: false });
    add({ names: ["twitch"], onDiscord: false });
    add({ names: ["theirs"] }, addServer());
    await saved();
    expect(await slashes()).toEqual([]);
  });

  test('"!hi" in a channel is a normal message, and asks nothing', async () => {
    add({});
    await saved();
    bot.sent.length = 0;
    reads.length = 0;
    bot.gateway("MESSAGE_CREATE", bot.messagePayload(server, "!hi"));
    await bot.settle();
    expect(bot.sent).toEqual([]);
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
    expect((await use("hi"))[0]).toMatchObject({ content: "You can't use this command.", flags: 64 });
    const withRole = { member: bot.memberPayload(server, bot.MEMBER_ID, { roles: [bot.idsIn(server).memberRole] }) };
    expect((await use("hi", undefined, withRole))[0]?.content).toBe("Hi user-2");
  });

  test("a Twitch moderator, through the connected account", async () => {
    add({ discordWho: { everyone: false, twitchRoles: ["moderator"] } });
    await saved();
    expect((await use("hi"))[0]).toMatchObject({ content: CONNECT, flags: 64 });
    link();
    expect((await use("hi"))[0]?.content).toBe("You can't use this command.");
    link(bot.OTHER_ID, "777");
    twitch.moderators = ["777"];
    expect((await use("hi", undefined, { member: bot.memberPayload(server, bot.OTHER_ID) }))[0]?.content).toBe("Hi user-3");
  });
});

describe("a command that needs a Twitch account", () => {
  const points = { answer: "{{ event.name }}: {{ viewer.points }}" };

  test("not connected: a button to do that", async () => {
    add(points);
    await saved();
    const [reply] = await use("hi");
    expect(reply).toMatchObject({ content: CONNECT, flags: 64 });
    expect(JSON.stringify(reply?.components)).toContain("https://streamwizard.test/discord/link");
  });

  test("connected: it shows the value of the Twitch account", async () => {
    const asked: Row[] = [];
    functions.apply_viewer_state_op = (args) => (asked.push(args), { key: "points", viewer_id: args.p_viewer_id, viewer_name: null, value: 11, exists: true, updated_at: null });
    add(points);
    await saved();
    link();
    expect((await use("hi"))[0]?.content).toBe("user-2: 11");
    expect(asked[0]).toMatchObject({ p_op: "get", p_viewer_id: "4242" });
  });
});

describe("a command that starts a workflow", () => {
  const starts = (settings: Partial<CommandInput> = {}, patch: Row = {}) => {
    const workflowId = addWorkflow(server, "command.used", {}, { name: "Hype", ...patch });
    add({ names: ["hype"], answer: null, startsWorkflow: true, workflowId, ...settings });
    return workflowId;
  };

  test("starts it once, and needs no Twitch account", async () => {
    const workflowId = starts();
    await saved();
    expect((await use("hype", "let's go"))[0]).toMatchObject({ content: "On it! /hype is running.", flags: 64 });
    const about = { workflowId, platform: "discord", command: "hype", name: "user-2", user: null, messageId: null };
    expect(events()).toMatchObject([
      { type: "command.used", provider: "discord", broadcasterId: channelOf(accountOf(server)), data: { ...about, text: "let's go", server: { id: server }, member: { id: bot.MEMBER_ID, roles: [], isBoosting: false } } },
    ]);
  });

  test("it knows who connected Twitch", async () => {
    starts();
    await saved();
    link();
    await use("hype");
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
    expect(queued).toEqual([]);
  });

  test("when the engine can't take it, it says try again", async () => {
    starts();
    await saved();
    redis.is = "away";
    expect((await use("hype"))[0]?.content).toBe("On it! /hype is running.");
    expect(bot.sent.slice(1)).toMatchObject([{ method: "PATCH", body: { content: TRY_LATER } }]);
  });

  test("when the engine couldn't take it, the next try doesn't wait for the cooldown", async () => {
    starts({ cooldown: { globalSeconds: 60, userSeconds: 60 } });
    await saved();
    redis.is = "away";
    await use("hype");
    redis.is = "fine";
    await use("hype");
    expect(queued).toHaveLength(1);
    await use("hype");
    expect(queued).toHaveLength(1);
  });

  test("one that answers by itself: everybody sees that, and the engine knows where to", async () => {
    starts({}, { answers: true });
    await saved();
    // "thinking…", for everybody.
    const [reply] = await use("hype");
    expect(bot.sent).toMatchObject([{ body: { type: 5 } }]);
    expect(reply?.flags ?? 0).toBe(0);
    const [event] = events();
    const token = decodeURIComponent(bot.sent[0]!.path.split("/")[3]!);
    expect(answersTo.get(event!.id)).toEqual({ applicationId: expect.any(String), token });
    // The event is kept with the run, so it can't have the token.
    expect(JSON.stringify(event)).not.toContain(token);
  });

  test("no answer after a while: the bot says it's running, unless the answer just came", async () => {
    starts({}, { answers: true });
    await saved();
    const waitForIt = async () => {
      thinking.splice(0).forEach((done) => done());
      await bot.settle();
      return bot.sent.slice(1);
    };
    await use("hype");
    expect(await waitForIt()).toMatchObject([{ method: "PATCH", path: expect.stringMatching(/original$/), body: { content: "On it! /hype is running." } }]);
    await use("hype");
    answered.add(events()[1]!.id);
    expect(await waitForIt()).toEqual([]);
  });

  test("the engine can't take one that answers: no endless thinking", async () => {
    starts({}, { answers: true });
    await saved();
    redis.is = "away";
    await use("hype");
    expect(bot.sent.slice(1)).toMatchObject([{ method: "PATCH", body: { content: TRY_LATER } }]);
    expect(thinking).toEqual([]);
  });

  test("nothing starts when Discord didn't take the first answer in time", async () => {
    starts();
    await saved();
    bot.discordAnswers.with = (_method, path) => (path.startsWith("/interactions/") ? Response.json({ code: 10062, message: "Unknown interaction" }, { status: 404 }) : null);
    await use("hype");
    expect(queued).toEqual([]);
  });
});

test("only real uses count for the Commands page", async () => {
  const counted = spyOn(commandUses, "record");
  const id = add({});
  add({ names: ["mods"], discordWho: { everyone: false, roleIds: [bot.idsIn(server).memberRole] } });
  await saved();
  await use("hi");
  await use("mods");
  await use("nothere");
  expect(counted.mock.calls).toEqual([[id, "discord"]]);
  counted.mockRestore();
});

describe("Twitch is away or slow", () => {
  test("away is try again later, never a no", async () => {
    add({ discordWho: { everyone: false, twitchRoles: ["moderator"] } });
    await saved();
    link();
    twitch.isAway = true;
    expect((await use("hi"))[0]).toMatchObject({ content: TRY_LATER, flags: 64 });
    expect((await use("hi"))[0]).toMatchObject({ content: TRY_LATER, flags: 64 });
    expect(bot.reported).toHaveLength(1);
  });

  test("slow gets a sign of life first, and then the answer", async () => {
    add({ discordWho: { everyone: false, twitchRoles: ["moderator"] } });
    await saved();
    link();
    twitch.moderators = ["4242"];
    twitch.takesMs = 2_300;
    bot.sent.length = 0;
    bot.useCommand(server, "hi");
    await Bun.sleep(2_600);
    await bot.settle();
    expect(bot.sent.map(({ body }) => (body as { type?: number }).type)).toEqual([5, undefined]);
    expect((bot.sent[1]?.body as Body).content).toBe("Hi user-2");
  });
});
