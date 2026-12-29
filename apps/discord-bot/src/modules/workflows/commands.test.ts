import { beforeEach, describe, expect, test } from "bun:test";
import { defaultReply, RESERVED_COMMAND_NAMES } from "@repo/workflows/catalog/discord-command";
import * as bot from "@/test/fake-bot";
import { outage, rowsOf } from "@/test/fake-database";
import { accountOf, addServer, addWorkflow, channelOf, command, events, factsOf, limitCommands, person, queued, redis, save } from "./test-support";

const client = await bot.startBot();
const { plainCommand } = await import("@/modules/commands/plain-command");
const { workflowCommands } = await import("@/modules/commands/workflow-commands");
const { wantedCommands } = await import("@/modules/commands/wanted");
const { NOT_HERE, TRY_AGAIN, TRY_LATER } = await import("@/modules/interactions/answers");
const { getServerAccess } = await import("@/modules/servers/access");
const { NOT_ON } = await import("./commands");
const { startWorkflows } = await import("./jobs");
const { resetLimits } = await import("./limits");
startWorkflows(client);

const COMMAND = "discord.command_used";
const ON_IT = defaultReply("vote");
let server: string;

beforeEach(() => {
  bot.resetBot();
  resetLimits();
  queued.length = 0;
  redis.is = "fine";
  server = addServer();
});

/** The streamer saved something in the dashboard. */
const saved = () => save(server);
const names = async (guildId = server) => (await workflowCommands(guildId)).map(({ name }) => name);
async function use(name: string, text?: string, patch: Record<string, unknown> = {}): Promise<void> {
  bot.useCommand(server, name, text === undefined ? [] : [{ name: "text", type: 3, value: text }], patch);
  await bot.settle();
}
const refuse = (code: number) => () => Response.json({ code, message: "no" }, { status: code === 10062 ? 404 : 400 });

test("our own slash commands are all names a workflow can't take", () => {
  const ours = [...client.commands.values()].filter(({ data }) => "description" in data).map(({ data }) => data.name);
  expect(ours.length).toBeGreaterThan(20);
  expect(ours.filter((name) => !RESERVED_COMMAND_NAMES.includes(name))).toEqual([]);
});

describe("the commands in Discord", () => {
  test("are those for this server and those for all servers of the streamer", async () => {
    const other = addServer({}, accountOf(server));
    const strangers = addServer();
    addWorkflow(server, COMMAND, command("vote", { takesText: "required", textHint: "Your game" }));
    addWorkflow(server, COMMAND, command("here", { serverId: server }));
    addWorkflow(server, COMMAND, command("there", { serverId: other }));
    addWorkflow(server, COMMAND, command("off"), { enabled: false });
    addWorkflow(strangers, COMMAND, command("theirs"));
    await saved();
    expect(await workflowCommands(server)).toEqual([
      { type: 1, name: "vote", description: "What vote does", options: [{ type: 3, name: "text", description: "Your game", required: true, max_length: 1000 }] },
      { type: 1, name: "here", description: "What here does", options: [] },
    ]);
    expect(await names(other)).toEqual(["vote", "there"]);
  });

  test("stand next to our own, which keep their name", async () => {
    addWorkflow(server, COMMAND, command("vote"));
    addWorkflow(server, COMMAND, command("ping"));
    await saved();
    const wanted = await wantedCommands(client, server, await getServerAccess(server));
    expect(wanted.filter(({ name }) => name === "vote")).toHaveLength(1);
    expect(wanted.filter(({ name }) => name === "ping")).toEqual([plainCommand(client.commands.get("ping")!.data.toJSON())]);
  });

  test("of two with one name the oldest counts, also when somebody uses it", async () => {
    addWorkflow(server, COMMAND, command("vote", { reply: "The second" }), { created_at: "2026-06-02T00:00:00.000Z" });
    addWorkflow(server, COMMAND, command("vote", { reply: "The first" }), { created_at: "2026-06-01T00:00:00.000Z" });
    await saved();
    expect(await names()).toEqual(["vote"]);
    await use("vote");
    expect(bot.answers()).toEqual(["The first"]);
  });

  test("more than the plan allows: the oldest ones stay, over all servers together", async () => {
    limitCommands(2);
    const other = addServer({}, accountOf(server));
    for (const [name, serverId] of [["one", other], ["two", ""], ["three", server]]) addWorkflow(server, COMMAND, command(name!, { serverId }));
    await saved();
    expect(await names()).toEqual(["two"]);
    await use("three");
    expect(bot.answers()).toEqual([NOT_ON]);
  });

  test("a save counts at once", async () => {
    addWorkflow(server, COMMAND, command("vote"));
    await saved();
    expect(await names()).toEqual(["vote"]);
    rowsOf("workflows")[0]!.enabled = false;
    await saved();
    expect(await names()).toEqual([]);
  });

  test("that can't be read are an error, never an empty list", async () => {
    addWorkflow(server, COMMAND, command("vote"));
    await saved();
    await names();
    outage.of = (name) => name === "workflow_triggers";
    await saved();
    await expect(names()).rejects.toThrow("Couldn't load the live workflows");
  });

  test("a server without a plan, and one whose streamer has no Twitch channel, have none", async () => {
    addWorkflow(server, COMMAND, command("vote"));
    rowsOf("integrations_twitch").length = 0;
    await saved();
    expect(await names()).toEqual([]);
    const ended = addServer({ has_plan: false });
    addWorkflow(ended, COMMAND, command("vote"));
    await save(ended);
    expect(await names(ended)).toEqual([]);
  });
});

describe("somebody uses a command", () => {
  test("they get the streamer's answer, and the engine gets who, where and what", async () => {
    addWorkflow(server, COMMAND, command("vote", { takesText: "optional", reply: "Thanks @everyone" }));
    await saved();
    bot.useCommand(server, "vote", [{ name: "text", type: 3, value: "  Mario Kart " }], { id: "1320000000000000001" });
    await bot.settle();
    expect(bot.sent.map(({ body }) => body)).toEqual([
      { type: 4, data: expect.objectContaining({ content: "Thanks @everyone", flags: 64, allowed_mentions: { parse: [] } }) },
    ]);
    const userId = accountOf(server);
    expect(queued).toEqual([
      {
        jobId: "evt_discord_1320000000000000001",
        job: {
          userId,
          chainDepth: 0,
          test: false,
          event: {
            type: "discord.command_used",
            provider: "discord",
            id: "1320000000000000001",
            broadcasterId: channelOf(userId),
            occurredAt: new Date(Number((1320000000000000001n >> 22n) + 1420070400000n)).toISOString(),
            data: {
              server: { id: server, name: `Server ${server.slice(-1)}` },
              member: { id: bot.MEMBER_ID, name: "user-2", ...factsOf(bot.MEMBER_ID), isBoosting: false },
              channel: { id: bot.idsIn(server).general, name: "channel-01" },
              command: "vote",
              text: "Mario Kart",
            },
          },
        },
      },
    ]);
    expect(bot.reported).toEqual([]);
  });

  test("without an answer of the streamer's own", async () => {
    addWorkflow(server, COMMAND, command("vote"));
    await saved();
    await use("vote");
    expect(bot.answers()).toEqual([ON_IT]);
  });

  test("a workflow that was just switched off says so, and nothing starts", async () => {
    addWorkflow(server, COMMAND, command("vote"), { enabled: false });
    await saved();
    await use("vote");
    expect(bot.answers()).toEqual([NOT_ON]);
    expect(queued).toEqual([]);
  });

  test("nowhere but in the active server of a streamer", async () => {
    const nobodys = "90000000000000003";
    bot.inServer(nobodys);
    const ended = addServer({ has_plan: false });
    addWorkflow(ended, COMMAND, command("vote"));
    for (const id of [ended, nobodys]) bot.useCommand(id, "vote");
    await bot.settle();
    expect(bot.answers()).toEqual([NOT_HERE, NOT_HERE]);
    expect(queued).toEqual([]);
  });

  test("still works with the workflows from before while the database is away", async () => {
    addWorkflow(server, COMMAND, command("vote"));
    await saved();
    await names();
    outage.of = (name) => name === "workflow_triggers";
    await use("vote");
    expect(bot.answers()).toEqual([ON_IT]);
    expect(queued).toHaveLength(1);
  });

  test("one person can't start them without end", async () => {
    addWorkflow(server, COMMAND, command("vote"));
    await saved();
    for (let i = 0; i < 25; i++) bot.useCommand(server, "vote");
    await bot.settle();
    expect(queued).toHaveLength(20);
    expect(bot.answers().filter((answer) => answer === ON_IT)).toHaveLength(20);
    expect(bot.answers().filter((answer) => answer.startsWith("That's a lot"))).toHaveLength(5);
  });
});

describe("when the queue doesn't take it", () => {
  beforeEach(async () => {
    addWorkflow(server, COMMAND, command("vote"));
    await saved();
  });

  test("Redis away: they get their answer, and hear that it didn't go through", async () => {
    redis.is = "away";
    await use("vote");
    expect(bot.sent.map(({ method, body }) => [method, (body as { data?: { content: string }; content?: string }).data?.content ?? (body as { content?: string }).content])).toEqual([
      ["POST", ON_IT],
      ["POST", TRY_LATER],
    ]);
  });

  test("Redis that hangs holds up no answer", async () => {
    redis.is = "stuck";
    await use("vote");
    await use("vote", undefined, { member: { ...bot.memberPayload(server, bot.OTHER_ID), permissions: "0" } });
    expect(bot.answers()).toEqual([ON_IT, ON_IT]);
  });

  test("a crowd gets its answers, and the queue a part of it", async () => {
    for (let i = 0; i < 1000; i++) {
      bot.servers.get(server)!.members.set(person(i), []);
      bot.useCommand(server, "vote", [], { member: { ...bot.memberPayload(server, person(i)), permissions: "0" } });
    }
    await bot.settle();
    expect(bot.answers().filter((answer) => answer === ON_IT)).toHaveLength(300);
    expect(bot.answers().filter((answer) => answer === TRY_LATER)).toHaveLength(700);
    expect(events()).toHaveLength(300);
    // One answer each: a second message counts for how much the whole bot may send.
    expect(bot.sent).toHaveLength(1000);
  });
});

describe("two copies of the bot during a deploy", () => {
  beforeEach(async () => {
    addWorkflow(server, COMMAND, command("vote"));
    await saved();
  });

  test("the other one answered: this one says nothing, and hands in the same event", async () => {
    bot.discordAnswers.with = (_method, path) => (path.startsWith("/interactions/") ? refuse(40060)() : null);
    redis.is = "away";
    await use("vote");
    redis.is = "fine";
    await use("vote", undefined, { id: "1320000000000000002" });
    await use("vote", undefined, { id: "1320000000000000002" });
    expect(bot.sent).toHaveLength(3);
    expect(queued.map(({ jobId }) => jobId)).toEqual(["evt_discord_1320000000000000002"]);
    expect(bot.reported).toEqual([]);
  });

  test("nobody answered in time: they see that it failed, so nothing starts", async () => {
    bot.discordAnswers.with = (_method, path) => (path.startsWith("/interactions/") ? refuse(10062)() : null);
    await use("vote");
    expect(queued).toEqual([]);
    expect(bot.reported).toEqual([]);
  });
});

test("an error says to try again and is reported", async () => {
  addWorkflow(server, COMMAND, command("vote"));
  await saved();
  await names();
  let asked = 0;
  bot.discordAnswers.with = (_method, path) => (path.startsWith("/interactions/") && ++asked === 1 ? Response.json({ code: 0, message: "broken" }, { status: 400 }) : null);
  await use("vote");
  expect(bot.answers()).toEqual([ON_IT, TRY_AGAIN]);
  expect(queued).toEqual([]);
  expect(bot.reported.map(({ area }) => area)).toEqual(["discord-bot commands: streamer"]);
});

