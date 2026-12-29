import { beforeEach, describe, expect, spyOn, test } from "bun:test";
import { workflowButtonCustomId } from "@repo/discord-message";
import * as bot from "@/test/fake-bot";
import { outage, reads, rowsOf, type Row } from "@/test/fake-database";
import { accountOf, addServer, addWorkflow, command, events, fromDiscord, giveUp, queued, redis, save } from "./test-support";

const client = await bot.startBot();
const schedule = await import("@/modules/commands/schedule");
const { forgetTriggers, freshTriggers, knownTriggers, triggersIn } = await import("./live-triggers");
const { checkWorkflows, startWorkflows, stopWorkflows } = await import("./jobs");
const { workflowServer } = await import("./server");
const { dropServerAccess, getServerAccess } = await import("@/modules/servers/access");
const markDirty = spyOn(schedule, "markCommandsDirty");
startWorkflows(client);

let server: string;
beforeEach(() => {
  bot.resetBot();
  queued.length = 0;
  redis.is = "fine";
  server = addServer();
});

const types = async () => [...(await freshTriggers()).values()].flat().map(({ type }) => type);

describe("the live workflows", () => {
  test("only the ones that are on and start on something in Discord, as far as their settings still fit", async () => {
    addWorkflow(server, "discord.member_joined", { serverId: "" });
    addWorkflow(server, "discord.role_gained", { roleId: bot.idsIn(server).memberRole });
    addWorkflow(server, "discord.command_used", command("vote"), { enabled: false });
    addWorkflow(server, "discord.button_clicked", { buttonName: "" });
    addWorkflow(server, "twitch.raid", {});
    forgetTriggers();
    expect(await types()).toEqual(["discord.member_joined", "discord.role_gained"]);
  });

  test("all of them, also with more than one answer of the database can hold", async () => {
    for (let i = 0; i < 2300; i++) addWorkflow(server, "discord.member_joined", { serverId: "" });
    forgetTriggers();
    bot.forgetTraces();
    expect(await types()).toHaveLength(2300);
    expect(reads.filter((name) => name === "workflow_triggers")).toHaveLength(3);
  });

  test("the ones for this server and for all servers of the streamer, not for another one", async () => {
    addWorkflow(server, "discord.member_joined", { serverId: "" });
    addWorkflow(server, "discord.member_joined", { serverId: server });
    addWorkflow(server, "discord.member_joined", { serverId: "100000000000000009" });
    addWorkflow(addServer(), "discord.member_joined", { serverId: "" });
    forgetTriggers();
    const here = workflowServer(server, await getServerAccess(server))!;
    expect(triggersIn(here, await freshTriggers(), "discord.member_joined").map(({ config }) => config.serverId)).toEqual(["", server]);
  });

  test("an event goes on with the last ones that could be read", async () => {
    addWorkflow(server, "discord.member_joined", { serverId: "" });
    await save(server);
    outage.of = (name) => name === "workflow_triggers";
    await save(server);
    expect([...(await knownTriggers()).values()].flat()).toHaveLength(1);
    await expect(freshTriggers()).rejects.toThrow("workflow_triggers is away");
  });

  test("a list that was asked for earlier and comes in later doesn't count any more", async () => {
    const fromDatabase = globalThis.fetch;
    let letGo = () => {};
    const slow = spyOn(globalThis, "fetch").mockImplementationOnce((async (...request: Parameters<typeof fetch>) => {
      const answer = await fromDatabase(...request);
      await new Promise<void>((resolve) => (letGo = resolve));
      return answer;
    }) as typeof fetch);
    forgetTriggers();
    const earlier = types();
    await bot.settle();
    addWorkflow(server, "discord.member_joined", { serverId: "" });
    forgetTriggers();
    expect(await types()).toEqual(["discord.member_joined"]);
    letGo();
    expect(await earlier).toEqual(["discord.member_joined"]);
    slow.mockRestore();
  });
});

describe("a change gets the server ready", () => {
  const changes = async (): Promise<string[]> => {
    markDirty.mockClear();
    await checkWorkflows(client);
    return [...new Set(markDirty.mock.calls.map(([guildId]) => guildId))];
  };

  test("the commands of the servers of that streamer, and no others", async () => {
    const second = addServer({}, accountOf(server));
    const other = addServer();
    addWorkflow(other, "discord.command_used", command("vote"));
    await changes();
    expect(await changes()).toEqual([]);

    addWorkflow(server, "discord.command_used", command("vote"));
    expect((await changes()).sort()).toEqual([server, second].sort());
    const { config } = rowsOf("workflow_triggers").at(-1) as { config: Row };
    config.description = "Something else";
    expect((await changes()).sort()).toEqual([server, second].sort());
    expect(await changes()).toEqual([]);
    rowsOf("workflows").at(-1)!.enabled = false;
    expect((await changes()).sort()).toEqual([server, second].sort());
  });

  test("two streamers who save at the same moment, and nobody else's", async () => {
    const other = addServer();
    const third = addServer();
    addWorkflow(third, "discord.command_used", command("vote"));
    await changes();
    for (const id of [server, other]) addWorkflow(id, "discord.command_used", command("vote"));
    expect((await changes()).sort()).toEqual([server, other].sort());
  });

  test("again in the next round when the database was away in between", async () => {
    await changes();
    addWorkflow(server, "discord.command_used", command("vote"));
    outage.of = (name) => name === "active_discord_servers";
    await expect(changes()).rejects.toThrow();
    outage.of = null;
    expect(await changes()).toEqual([server]);
  });

  test("one server that fails doesn't hold up another one, and is tried again", async () => {
    const other = addServer();
    await changes();
    // What the bot may do there is known for a minute.
    await getServerAccess(other);
    for (const id of [server, other]) addWorkflow(id, "discord.role_gained", { roleId: bot.idsIn(id).memberRole });
    dropServerAccess(server);
    outage.of = (name) => name === "discord_servers";
    await changes();
    outage.of = null;
    for (const id of [server, other]) await fromDiscord("GUILD_MEMBER_UPDATE", bot.memberPayload(id, bot.MEMBER_ID, { roles: [bot.idsIn(id).memberRole] }));
    await bot.settle();
    expect(events().map(({ data }) => "server" in data && data.server?.id)).toEqual([other]);
    expect(await changes()).toEqual([server]);
  });

  test("nor another one of the same streamer", async () => {
    const second = addServer({}, accountOf(server));
    await changes();
    await getServerAccess(second);
    for (const id of [server, second]) addWorkflow(id, "discord.role_gained", { roleId: bot.idsIn(id).memberRole });
    dropServerAccess(server);
    outage.of = (name) => name === "discord_servers";
    expect((await changes()).sort()).toEqual([server, second].sort());
    outage.of = null;
    await bot.settle();
    await fromDiscord("GUILD_MEMBER_UPDATE", bot.memberPayload(second, bot.MEMBER_ID, { roles: [bot.idsIn(second).memberRole] }));
    await bot.settle();
    expect(events()).toHaveLength(1);
    expect((await changes()).sort()).toEqual([server, second].sort());
  });
});

test("the bot stops after what it is still looking up is in the queue", async () => {
  addWorkflow(server, "discord.role_gained", { roleId: bot.idsIn(server).memberRole });
  addWorkflow(server, "discord.button_clicked", { buttonName: "join" });
  await save(server);
  bot.pressButton(server, workflowButtonCustomId("b1", "join"));
  await fromDiscord("GUILD_MEMBER_UPDATE", bot.memberPayload(server, bot.MEMBER_ID, { roles: [bot.idsIn(server).memberRole] }));
  await stopWorkflows();
  const inTime = events().map(({ type }) => type);
  await bot.settle();
  startWorkflows(client);
  expect(inTime.sort()).toEqual(["discord.button_clicked", "discord.role_gained"]);
});

test("the bot stops within two seconds, also when Redis never takes the last event", async () => {
  addWorkflow(server, "discord.member_joined", { serverId: "" });
  await save(server);
  redis.is = "stuck";
  await fromDiscord("GUILD_MEMBER_ADD", bot.memberPayload(server, bot.NEWCOMER_ID, { joined_at: "2027-03-01T18:00:00.000Z" }));
  await bot.settle();
  const sleep = spyOn(Bun, "sleep").mockResolvedValue(undefined);
  await stopWorkflows();
  giveUp();
  expect(sleep.mock.calls).toEqual([[2000]]);
  sleep.mockRestore();
  startWorkflows(client);
});
