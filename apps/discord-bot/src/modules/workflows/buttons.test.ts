import { beforeEach, describe, expect, spyOn, test } from "bun:test";
import { MessageComponentInteraction, type Message } from "discord.js";
import { workflowButtonCustomId } from "@repo/discord-message";
import * as bot from "@/test/fake-bot";
import { outage, reads, rowsOf, type Row } from "@/test/fake-database";
import { accountOf, addServer, addWorkflow, channelOf, events, factsOf, giveUp, person, queued, redis, save } from "./test-support";

const client = await bot.startBot();
const { NOT_HERE, TRY_LATER } = await import("@/modules/interactions/answers");
const { NOTHING_BEHIND } = await import("./buttons");
const { startWorkflows } = await import("./jobs");
const { resetLimits } = await import("./limits");
startWorkflows(client);

const BUTTON = "discord.button_clicked";
/** A message a workflow sent, with a run waiting for a press under it. */
const MESSAGE = "1330000000000000001";
let server: string;

beforeEach(async () => {
  // What an earlier test left waiting for Redis counts as a crowd.
  giveUp();
  await bot.settle();
  bot.resetBot();
  resetLimits();
  queued.length = 0;
  redis.is = "fine";
  server = addServer();
});

const by = (id: string): Row => ({ member: { ...bot.memberPayload(server, id), permissions: "0" } });
const under = (messageId: string): Row => ({ message: bot.messagePayload(server, "", { id: messageId, author: { id: bot.BOT_ID, username: "bot", discriminator: "0" } }) });
async function press(name: string, patch: Row = {}, buttonId = "3f0c1f5e-7a55-4a57-9a3c-0d1f0c1f5e7a"): Promise<void> {
  bot.pressButton(server, workflowButtonCustomId(buttonId, name), patch);
  await bot.settle();
}
const runWaits = (match: Row, patch: Row = {}) =>
  rowsOf("workflow_waits").push({ id: `10000000-0000-4000-8000-00000000000${rowsOf("workflow_waits").length + 1}`, user_id: accountOf(server), topic: BUTTON, match, consumed_at: null, expires_at: "2999-01-01T00:00:00.000Z", ...patch });
/** What the presser sees: "seen" is only that it was taken. */
const heard = () => bot.sent.map(({ body }) => {
  const { type, data, content } = body as { type?: number; data?: { content: string }; content?: string };
  return type === 6 ? "seen" : (data?.content ?? content);
});

test("a button in a message of the streamer's own starts the workflow with its name", async () => {
  addWorkflow(server, BUTTON, { buttonName: "Join", serverId: server });
  await save(server);
  await press("join", { id: "1320000000000000001", ...under("1310000000000000001") });
  expect(heard()).toEqual(["seen"]);
  const userId = accountOf(server);
  expect(queued).toEqual([
    {
      jobId: "evt_discord_1320000000000000001",
      job: {
        userId,
        chainDepth: 0,
        test: false,
        event: {
          type: BUTTON,
          provider: "discord",
          id: "1320000000000000001",
          broadcasterId: channelOf(userId),
          occurredAt: new Date(Number((1320000000000000001n >> 22n) + 1420070400000n)).toISOString(),
          data: {
            server: { id: server, name: `Server ${server.slice(-1)}` },
            member: { id: bot.MEMBER_ID, name: "user-2", ...factsOf(bot.MEMBER_ID), isBoosting: false },
            channel: { id: bot.idsIn(server).general, name: "channel-01" },
            messageId: "1310000000000000001",
            button: "join",
          },
        },
      },
    },
  ]);
  // Known without a question to the database.
  expect(reads).not.toContain("workflow_waits");
});

describe("a button in a message that a workflow sent", () => {
  test("goes to the run that waits for it", async () => {
    runWaits({ messageIds: [MESSAGE], button: "Yes" });
    await press("yes", under(MESSAGE), "b1");
    expect(heard()).toEqual(["seen"]);
    expect(events()).toEqual([expect.objectContaining({ type: BUTTON, data: expect.objectContaining({ messageId: MESSAGE, button: "yes" }) })]);
  });

  test.each<[string, Row, Row]>([
    ["another message", { messageIds: ["1330000000000000002"] }, {}],
    ["another button", { messageIds: [MESSAGE], button: "no" }, {}],
    ["somebody else", { messageIds: [MESSAGE], personId: bot.OTHER_ID }, {}],
    ["a press that came already", { messageIds: [MESSAGE] }, { consumed_at: "2026-01-01T00:00:00.000Z" }],
    ["a time that ran out", { messageIds: [MESSAGE] }, { expires_at: "2026-01-01T00:00:00.000Z" }],
    ["another streamer's run", { messageIds: [MESSAGE] }, { user_id: "somebody-else" }],
  ])("does nothing when the run waited for %s", async (_what, match, patch) => {
    runWaits(match, patch);
    await press("yes", under(MESSAGE));
    expect(heard()).toEqual(["seen", NOTHING_BEHIND]);
    expect(queued).toEqual([]);
  });

  test("goes to the engine when the database doesn't say whether a run waits", async () => {
    outage.of = (name) => name === "workflow_waits";
    await press("yes", under(MESSAGE));
    expect(heard()).toEqual(["seen"]);
    expect(queued).toHaveLength(1);
    expect(bot.reported.map(({ area }) => area)).toEqual(["discord-bot workflows: waiting runs"]);
  });
});

describe("nothing starts, and they hear why", () => {
  test("a workflow that is off, or for another server", async () => {
    const other = addServer({}, accountOf(server));
    addWorkflow(server, BUTTON, { buttonName: "join", serverId: "" }, { enabled: false });
    addWorkflow(server, BUTTON, { buttonName: "join", serverId: other });
    await save(server);
    await press("join");
    expect(heard()).toEqual(["seen", NOTHING_BEHIND]);
    expect(queued).toEqual([]);
  });

  test.each(["wf:", "wf::join", "wf:b1:", "wf:b1", `wf:b1:${"x".repeat(33)}`, "wf:b1:two\nlines"])("a button with a broken id: %j", async (customId) => {
    addWorkflow(server, BUTTON, { buttonName: "join", serverId: "" });
    await save(server);
    bot.pressButton(server, customId);
    await bot.settle();
    expect(heard()).toEqual([NOTHING_BEHIND]);
    expect(queued).toEqual([]);
    expect(bot.reported).toEqual([]);
  });

  test("a server whose plan ended", async () => {
    server = addServer({ has_plan: false });
    addWorkflow(server, BUTTON, { buttonName: "join", serverId: "" });
    await save(server);
    await press("join");
    expect(heard()).toEqual([NOT_HERE]);
    expect(queued).toEqual([]);
  });

  test("a direct message", async () => {
    bot.pressButton(null, workflowButtonCustomId("b1", "join"));
    await bot.settle();
    expect(heard()).toEqual([NOTHING_BEHIND]);
  });

  test("Redis is away", async () => {
    addWorkflow(server, BUTTON, { buttonName: "join", serverId: "" });
    await save(server);
    redis.is = "away";
    await press("join");
    expect(heard()).toEqual(["seen", TRY_LATER]);
  });
});

test("of two copies of the bot only the one that was first says something", async () => {
  bot.discordAnswers.with = (_method, path) => (path.startsWith("/interactions/") ? Response.json({ code: 40060, message: "no" }, { status: 400 }) : null);
  await press("join");
  expect(heard()).toEqual(["seen"]);
  addWorkflow(server, BUTTON, { buttonName: "join", serverId: "" });
  await save(server);
  await press("join");
  expect(queued).toHaveLength(1);
  expect(bot.reported).toEqual([]);
});

test("a press that nobody took in time starts nothing: they see that it failed", async () => {
  addWorkflow(server, BUTTON, { buttonName: "join", serverId: "" });
  await save(server);
  bot.discordAnswers.with = (_method, path) => (path.startsWith("/interactions/") ? Response.json({ code: 10062, message: "no" }, { status: 404 }) : null);
  await press("join");
  expect(queued).toEqual([]);
  expect(bot.reported).toEqual([]);
});

test("a crowd: every press is taken, and the queue and the database get a part of it", async () => {
  for (let i = 0; i < 1000; i++) {
    bot.servers.get(server)!.members.set(person(i), []);
    bot.pressButton(server, workflowButtonCustomId("b1", "nothing"), by(person(i)));
  }
  await bot.settle();
  expect(heard().filter((line) => line === "seen")).toHaveLength(300);
  // In the first answer, like the "seen".
  expect(bot.answers().filter((line) => line === TRY_LATER)).toHaveLength(700);
  expect(reads.filter((name) => name === "workflow_waits")).toHaveLength(300);

  addWorkflow(server, BUTTON, { buttonName: "join", serverId: "" });
  await save(server);
  resetLimits();
  redis.is = "stuck";
  bot.forgetTraces();
  // A Redis that takes everything and never says so.
  const other = addServer({}, accountOf(server));
  await save(other);
  for (const id of [server, other]) for (let i = 0; i < 400; i++) bot.pressButton(id, workflowButtonCustomId("b1", "join"), by(person(i)));
  await bot.settle();
  expect(bot.reported.map(({ error }) => String(error))).toEqual(["Error: The workflow engine's Redis is slow: 500 events are waiting for it"]);
  expect(heard().filter((line) => line === "seen")).toHaveLength(600);
});

test("a crowd that hears something more: the bot's other messages don't wait for all of those", async () => {
  const waiting: (() => void)[] = [];
  const followUp = spyOn(MessageComponentInteraction.prototype, "followUp").mockImplementation(() => new Promise((resolve) => waiting.push(() => resolve({} as Message))));
  for (let i = 0; i < 40; i++) bot.pressButton(server, workflowButtonCustomId("b1", "nothing"), by(person(i)));
  await bot.settle();
  expect(heard()).toHaveLength(40);
  expect(followUp).toHaveBeenCalledTimes(5);
  while (waiting.length > 0) {
    waiting.shift()!();
    await bot.settle();
  }
  expect(followUp).toHaveBeenCalledTimes(40);
  followUp.mockRestore();
});
