import { beforeEach, describe, expect, mock, setSystemTime, test } from "bun:test";
import type { RESTPostAPIApplicationCommandsJSONBody } from "discord.js";
import * as bot from "@/test/fake-bot";
import { outage, rowsOf } from "@/test/fake-database";
import { linkServer } from "@/test/fill-server";
import { commandsIn, discord, letPass, limitedFor, namesIn, resetCommands } from "./fake-commands";

// Which slash commands each server gets to see, as Discord ends up with them.

/** What the streamer's workflows add. */
let workflows: RESTPostAPIApplicationCommandsJSONBody[] = [];
mock.module("./workflow-commands", () => ({ workflowCommands: async () => workflows }));

const client = await bot.startBot();
const { startCommandSync } = await import("./sync");
const { markCommandsDirty } = await import("./schedule");
const { plainCommand } = await import("./plain-command");
const { directMessageCommands } = await import("./wanted");
const { dropServerCaches, syncServer } = await import("@/modules/servers/sync-server");

const { OWN_SERVER } = bot;
const PAUSE = 3_000;
const AGAIN = 10 * 60_000;
const DAY = 24 * 60 * 60_000;
/** What every server has. */
const EVERYWHERE = ["clear", "permissions", "ping", "privacy"];
const TICKETS = ["Create ticket for user", "Create ticket from message", "Pin in ticket", "ticket"];

let nextServer = 100;
/** A server of its own per test: what Discord refused is remembered for a day. */
let streamer: string;
let nobodys: string;

/** The commands of the workflows in the streamer's server. */
const workflow = (name: string, description = "What it does") => ({ type: 1 as const, name, description });
const changes = () => bot.sent.filter(({ path }) => path.includes("/commands")).map(({ method }) => method);
const problems = () => rowsOf("discord_server_problems").filter(({ feature }) => feature === "commands").map(({ feature, code, subject_id }) => [feature, code, subject_id]);

beforeEach(() => {
  bot.resetBot();
  resetCommands();
  // Standing still, so a slow machine changes nothing about the waits.
  setSystemTime(new Date("2026-12-24T12:00:00.000Z"));
  workflows = [];
  streamer = `90000000000000${nextServer++}`;
  nobodys = `90000000000000${nextServer++}`;
  dropServerCaches(OWN_SERVER);
});

/** A streamer's server with these switches on, and the bot starts. */
async function start(switches: Record<string, boolean> = {}, row: object = {}): Promise<void> {
  linkServer(streamer, { ...row }, { voice_enabled: false, clips_enabled: false, ...switches });
  bot.inServer(streamer);
  startCommandSync(client);
  await bot.settle();
}

/** Something was saved on the dashboard, and the pause after it is over. */
async function save(change: () => void): Promise<void> {
  change();
  dropServerCaches(streamer);
  await syncServer(client.guilds.cache.get(streamer)!);
  await letPass(PAUSE);
}
const settings = () => rowsOf("discord_server_settings").find((row) => row.guild_id === streamer)!;

describe("when the bot starts", () => {
  test("our own server gets every command", async () => {
    bot.inServer(OWN_SERVER);
    startCommandSync(client);
    await bot.settle();
    // All but /clip, which is about the channel of a streamer, and /birthday, which is for their servers.
    expect(namesIn(OWN_SERVER)).toEqual([...client.commands.keys()].filter((name) => name !== "clip" && name !== "birthday").sort());
    expect(changes()).toEqual(["PUT"]);
  });

  test("a streamer's server gets what is switched on, and what every server has", async () => {
    await start({ voice_enabled: true });
    const names = namesIn(streamer);
    expect(names).toEqual(expect.arrayContaining(["clear", "permissions", "ping", "voice-lock", "voice-rename-block"]));
    expect(names).not.toEqual(expect.arrayContaining(["ticket"]));
    expect(names.filter((name) => ["setup", "link", "rank", "ticket-admin"].includes(name))).toEqual([]);
  });

  test("/rank in a streamer's server is about whoever asks", async () => {
    await start({ analytics_members_enabled: true });
    const options = (guildId: string) => commandsIn.get(guildId)!.find(({ name }) => name === "rank")!.options as { name: string }[];
    expect(options(streamer).map(({ name }) => name)).toEqual(["timeframe"]);
    expect(namesIn(streamer)).not.toContain("leaderboard");
  });

  test("a server that is nobody's loses what is left there, and one whose plan ended all but /privacy", async () => {
    bot.inServer(nobodys);
    for (const id of [nobodys, streamer]) commandsIn.set(id, [{ id: "55", type: 1, name: "ping", description: "Pong" }]);
    await start({}, { has_plan: false });
    expect([namesIn(nobodys), namesIn(streamer)]).toEqual([[], ["privacy"]]);
  });

  test("nothing is sent where everything is right already", async () => {
    bot.inServer(OWN_SERVER);
    bot.inServer(nobodys);
    await start({ voice_enabled: true });
    bot.forgetTraces();
    startCommandSync(client);
    await bot.settle();
    expect(changes()).toEqual([]);
  });

  test("a command that reads different now is sent again, and keeps its id", async () => {
    await start();
    const ping = commandsIn.get(streamer)!.find(({ name }) => name === "ping")!;
    const { id } = ping;
    ping.description = "An older text";
    startCommandSync(client);
    await bot.settle();
    expect(commandsIn.get(streamer)!.find(({ name }) => name === "ping")).toMatchObject({ id, description: "Check the bot's latency" });
  });
});

describe("while the bot runs", () => {
  test("a switch that goes on adds its commands, and one that goes off takes them away", async () => {
    await start();
    expect(namesIn(streamer)).toEqual(EVERYWHERE);
    rowsOf("discord_ticket_settings").push({ guild_id: streamer, enabled: true });
    await save(() => {});
    expect(namesIn(streamer)).toEqual([...TICKETS, ...EVERYWHERE].sort());
    await save(() => (rowsOf("discord_ticket_settings")[0]!.enabled = false));
    expect(namesIn(streamer)).toEqual(EVERYWHERE);
  });

  test("a few saves in a row are one change in Discord", async () => {
    await start();
    bot.forgetTraces();
    settings().voice_enabled = true;
    dropServerCaches(streamer);
    for (let i = 0; i < 4; i++) markCommandsDirty(streamer);
    await bot.settle();
    expect(changes()).toEqual([]);
    await letPass(PAUSE);
    expect(changes()).toEqual(["PUT"]);
  });

  test("a plan that ends takes all of them away but /privacy", async () => {
    await start();
    await save(() => (rowsOf("discord_servers")[0]!.has_plan = false));
    expect(namesIn(streamer)).toEqual(["privacy"]);
  });

  test("a server the bot is added to gets none before somebody links it", async () => {
    await start();
    commandsIn.set(nobodys, [{ id: "55", type: 1, name: "ping", description: "Pong" }]);
    bot.joinServer(nobodys);
    await letPass(PAUSE);
    expect(namesIn(nobodys)).toEqual([]);
  });

  test("a server the bot left in the meantime isn't asked for", async () => {
    await start();
    markCommandsDirty(streamer);
    client.guilds.cache.delete(streamer);
    bot.forgetTraces();
    discord.closed.add(streamer);
    await letPass(PAUSE);
    expect(bot.reported).toEqual([]);
  });

  test("one server never has two changes at the same time", async () => {
    await start();
    settings().voice_enabled = true;
    dropServerCaches(streamer);
    bot.forgetTraces();
    startCommandSync(client);
    startCommandSync(client);
    await bot.settle();
    // The second one sees what the first one did.
    expect(changes()).toEqual(["PUT"]);
  });
});

describe("the commands of workflows", () => {
  test("are added next to ours, and go with the workflow", async () => {
    workflows = [workflow("vote")];
    await start();
    expect(namesIn(streamer)).toEqual([...EVERYWHERE, "vote"]);
    await save(() => (workflows = []));
    expect(namesIn(streamer)).toEqual(EVERYWHERE);
  });

  test("never take the name of one of our own, and of two with one name the first counts", async () => {
    workflows = [workflow("ping", "Not ours"), workflow("ticket"), workflow("vote", "First"), workflow("vote", "Second")];
    await start();
    const there = commandsIn.get(streamer)!;
    expect(namesIn(streamer)).toEqual([...EVERYWHERE, "vote"]);
    expect(there.find(({ name }) => name === "vote")?.description).toBe("First");
    expect(there.find(({ name }) => name === "ping")?.description).not.toBe("Not ours");
  });

  test("one that Discord refuses doesn't keep the others out, and the streamer hears which", async () => {
    workflows = [workflow("bad"), workflow("vote")];
    discord.refuses.add("bad");
    await start();
    expect(namesIn(streamer)).toEqual([...EVERYWHERE, "vote"]);
    expect(problems()).toEqual([["commands", "command_refused", "bad"]]);
    expect(rowsOf("discord_server_problems")[0]!.detail).toContain("/bad");
    expect(bot.reported).toEqual([]);
  });

  test("a refused one isn't sent again until it is changed", async () => {
    workflows = [workflow("bad")];
    discord.refuses.add("bad");
    await start();
    bot.forgetTraces();
    await save(() => {});
    expect(changes()).toEqual([]);
    expect(problems()).toHaveLength(1);

    discord.refuses.clear();
    await save(() => (workflows = [workflow("bad", "Better")]));
    expect(namesIn(streamer)).toContain("bad");
    expect(problems()).toEqual([]);
  });

  test("leaves the open problems of other features alone", async () => {
    const theirs = { guild_id: streamer, feature: "alerts", code: "channel_gone", subject_id: "a-target", last_seen_at: new Date().toISOString() };
    rowsOf("discord_server_problems").push(theirs);
    workflows = [workflow("bad")];
    discord.refuses.add("bad");
    await start();
    expect(problems()).toHaveLength(1);
    await save(() => (workflows = []));
    expect(problems()).toEqual([]);
    expect(rowsOf("discord_server_problems").filter(({ feature }) => feature === "alerts")).toEqual([theirs]);
  });

  test("a change that Discord refuses leaves the command as it was", async () => {
    workflows = [workflow("vote")];
    await start();
    discord.refuses.add("vote");
    await save(() => (workflows = [workflow("vote", "Refused text")]));
    // The next look, an hour later or after another save.
    await save(() => {});
    expect(namesIn(streamer)).toContain("vote");
    expect(commandsIn.get(streamer)!.find(({ name }) => name === "vote")?.description).toBe("What it does");
    expect(problems()).toEqual([["commands", "command_refused", "vote"]]);

    await save(() => (workflows = []));
    expect(namesIn(streamer)).not.toContain("vote");
  });
});

describe("when Discord gives a server no more new commands today", () => {
  test.each([
    ["with an error", null, DAY],
    ["with a wait of hours", limitedFor(5 * 3600), 5 * 3600_000],
  ])("%s: the streamer hears it, and it goes on by itself later", async (_how, tooMany, wait) => {
    await start();
    if (tooMany) discord.tooMany = tooMany;
    discord.newToday = 0;
    await save(() => (workflows = [workflow("vote")]));
    expect(namesIn(streamer)).toEqual(EVERYWHERE);
    expect(problems()).toEqual([["commands", "too_many_today", ""]]);
    expect(bot.reported).toEqual([]);

    discord.newToday = 200;
    setSystemTime(Date.now() + wait + 1000);
    await letPass(wait);
    expect(namesIn(streamer)).toContain("vote");
    expect(problems()).toEqual([]);
  });

  test("what has to go still goes, and what changed still changes", async () => {
    workflows = [workflow("vote"), workflow("old")];
    await start();
    discord.newToday = 0;
    await save(() => (workflows = [workflow("vote", "New text"), workflow("new")]));
    expect(namesIn(streamer)).toEqual([...EVERYWHERE, "vote"]);
    expect(commandsIn.get(streamer)!.find(({ name }) => name === "vote")?.description).toBe("New text");

    // And it doesn't keep asking for the new one.
    bot.forgetTraces();
    await save(() => {});
    expect(changes()).toEqual([]);
  });
});

describe("when something is away", () => {
  test("no answer from the database changes nothing, and it is tried again", async () => {
    await start({ voice_enabled: true });
    const before = namesIn(streamer);
    outage.of = (name) => name === "discord_servers";
    dropServerCaches(streamer);
    markCommandsDirty(streamer);
    await letPass(PAUSE);
    expect(namesIn(streamer)).toEqual(before);
    expect(bot.reported.map(({ area }) => area)).toEqual(["discord-bot commands: set"]);

    outage.of = null;
    settings().voice_enabled = false;
    await letPass(AGAIN);
    expect(namesIn(streamer)).toEqual(EVERYWHERE);
  });

  test("a server where the bot may not add commands says so on the dashboard", async () => {
    discord.closed.add(streamer);
    await start();
    expect(problems()).toEqual([["commands", "missing_permission", ""]]);
    expect(bot.reported).toEqual([]);
    discord.closed.clear();
    await save(() => {});
    expect(problems()).toEqual([]);
  });
});

test("every setting of our commands gets to Discord", () => {
  // Where a command works says nothing inside a server.
  const PLACES = ["contexts", "integration_types", "dm_permission"];
  const isSet = (one: unknown) => one !== undefined && one !== null && one !== false && !(Array.isArray(one) && one.length === 0);
  const said = (value: unknown): unknown => {
    if (Array.isArray(value)) return value.map(said);
    if (typeof value !== "object" || value === null) return value;
    return Object.fromEntries(
      Object.entries(value)
        .filter(([key, one]) => !PLACES.includes(key) && isSet(one))
        .map(([key, one]) => [key, said(one)]),
    );
  };
  for (const { data } of client.commands.values()) {
    expect(plainCommand(data.toJSON()).body).toEqual({ type: 1, ...(said(data.toJSON()) as object) });
  }
});

test("a direct message with the bot has four commands", () => {
  const commands = directMessageCommands([...client.commands.values()]);
  expect(commands.map(({ name, contexts }) => [name, contexts]).sort()).toEqual([["clips", [1]], ["link", [1]], ["ping", [1]], ["status", [1]]]);
});
