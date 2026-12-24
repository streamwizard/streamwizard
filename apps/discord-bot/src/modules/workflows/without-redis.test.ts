import { beforeEach, expect, spyOn, test } from "bun:test";
import { workflowButtonCustomId } from "@repo/discord-message";
import * as bot from "@/test/fake-bot";
import { reads, rowsOf } from "@/test/fake-database";
import { linkServer } from "@/test/fill-server";

// Without REDIS_URL the bot has no queue, and everything else works.

const client = await bot.startBot();
const { workflowCommands } = await import("@/modules/commands/workflow-commands");
const { dropServerCaches, syncServer } = await import("@/modules/servers/sync-server");
const { workflowIntake } = await import("./intake");
const { startWorkflows, stopWorkflows } = await import("./jobs");

const SERVER = "90000000000000021";

beforeEach(() => {
  bot.resetBot();
  linkServer(SERVER);
  rowsOf("integrations_twitch").push({ user_id: `owner-of-${SERVER}`, twitch_user_id: "1" });
  bot.inServer(SERVER);
  dropServerCaches(SERVER);
});

test("the bot says so once and asks for no workflows", async () => {
  expect(workflowIntake).toBeNull();
  const warn = spyOn(console, "warn").mockImplementation(() => {});
  startWorkflows(client);
  await syncServer(client.guilds.cache.get(SERVER)!);
  await bot.settle();
  expect(warn.mock.calls.flat()).toEqual(["[workflows] REDIS_URL is not set: nothing that happens in a streamer's Discord server starts a workflow"]);
  warn.mockRestore();
  expect(await workflowCommands(SERVER)).toEqual([]);
  expect(reads).not.toContain("workflow_triggers");
  await stopWorkflows();
});

test("a workflow button and an old command get a clear answer", async () => {
  bot.pressButton(SERVER, workflowButtonCustomId("b1", "join"));
  bot.useCommand(SERVER, "vote");
  await bot.settle();
  expect(bot.answers()).toEqual(["This button doesn't do anything right now.", "This command isn't switched on right now."]);
  expect(bot.reported).toEqual([]);
});
