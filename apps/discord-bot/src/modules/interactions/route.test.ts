import { beforeEach, describe, expect, test } from "bun:test";
import { buttonCustomId, roleButtonCustomId, workflowButtonCustomId } from "@repo/discord-message";
import * as bot from "@/test/fake-bot";
import { fillServer, linkServer, ticketIdIn } from "@/test/fill-server";
import { outage, rowsOf, writes } from "@/test/fake-database";

const client = await bot.startBot();
const { FEATURES } = await import("@/modules/features");
const { invalidateGuildPermissionCache } = await import("@/lib/permissions");
const { dropServerCaches } = await import("@/modules/servers/sync-server");
const { NOT_HERE, TRY_AGAIN } = await import("./answers");

const { idsIn, OWN_SERVER } = bot;
const STREAMER = "90000000000000002";
const NOBODY = "90000000000000003";
const BUTTON = "3f0c1f5e-7a55-4a57-9a3c-0d1f0c1f5e7a";

const ON = {};
const OFF = { voice_enabled: false };
const ENDED = { has_plan: false };

function setUp(guildId: string, link?: { row?: object; switches?: object; tickets?: boolean }): void {
  if (link) linkServer(guildId, { ...link.row }, { ...link.switches });
  bot.inServer(guildId);
  fillServer(guildId);
  if (link?.tickets === false) switchTicketsOff(guildId);
  dropServerCaches(guildId);
}

function switchTicketsOff(guildId: string): void {
  for (const row of rowsOf("discord_ticket_settings")) if (row.guild_id === guildId) row.enabled = false;
}

/** What somebody reads after `use`. Fails when the bot answers more than once. */
async function answerTo(use: () => void): Promise<string | undefined> {
  use();
  await bot.settle();
  const answers = bot.answers();
  expect(answers.length).toBeLessThanOrEqual(1);
  return answers[0];
}

/** Everybody else in the channel sees an answer without this flag. */
const wasPrivate = () => (bot.sent[0]?.body as { data?: { flags?: number } } | undefined)?.data?.flags === 64;

const slash = (name: string) => (id: string | null) => bot.useCommand(id, name);
const press = (customId: string) => (id: string | null) => bot.pressButton(id, customId);
const menu = (name: string) => (id: string) => bot.useMessageMenu(id, name);

beforeEach(() => bot.resetBot());

test("every command is with one feature, and every name a feature has is a command", () => {
  const named = FEATURES.flatMap(({ commands = [], finishingCommands = [] }) => [...commands, ...finishingCommands]);
  expect(named.filter((name) => !client.commands.has(name))).toEqual([]);
  expect(named.filter((name, index) => named.indexOf(name) !== index)).toEqual([]);
});

const OWN_ONLY = ["clips", "link", "recap", "serverstats", "setup", "status", "tag", "test-welcome", "ticket-admin"];

test("the commands only our own server has", () => {
  const named = new Set(FEATURES.flatMap(({ commands = [], finishingCommands = [] }) => [...commands, ...finishingCommands]));
  expect([...client.commands.keys()].filter((name) => !named.has(name)).sort()).toEqual(OWN_ONLY);
});

describe("our own server answers as before", () => {
  test.each([
    ["/setup", slash("setup"), "You need Manage Server to run setup."],
    ["/tag", slash("tag"), "Only staff can post tags."],
    ["/link", slash("link"), "Your Discord account is not connected to StreamWizard yet."],
    ["/clips", slash("clips"), "Your Discord account is not connected to StreamWizard yet."],
    ["/clear", slash("clear"), "You need Manage Messages to use this command."],
    ["/ping", slash("ping"), "Pinging..."],
    ["/serverstats", slash("serverstats"), "You need Manage Server to use this command."],
    ["/test-welcome", slash("test-welcome"), "You need Manage Server to use this command."],
    ["/ticket-admin", slash("ticket-admin"), "You need Manage Server to configure ticketing."],
    ["/permissions", slash("permissions"), "Only the server owner can manage command permissions."],
    ["/voice-lock", slash("voice-lock"), "This only works in a temporary voice channel. Join one, or run it from that channel's chat."],
    ["/voice-clean", slash("voice-clean"), "Only staff with Manage Channels can clean up voice channels."],
    ["/voice-rename-block", slash("voice-rename-block"), "Only voice staff can block renames."],
    ["/voice-rename-unblock", slash("voice-rename-unblock"), "Only voice staff can lift rename blocks."],
    ["Create ticket from message", menu("Create ticket from message"), "What kind of ticket is this?"],
    ["the panel's button", press("ticket:create"), "What kind of ticket is this?"],
    ["a claim", press(`ticket:claim:${ticketIdIn(OWN_SERVER)}`), "Only staff can claim tickets."],
    ["a voice button", press("voice:invite"), "This channel is gone."],
    ["a setup button", press("setup:welcome-channel-skip"), "You need Manage Server to run setup."],
    ["a built link button", press(buttonCustomId("link_account", BUTTON)), "Your Discord account isn't connected to StreamWizard yet. Use the button below to link it."],
    ["a built ticket button", press(buttonCustomId("create_ticket", BUTTON)), "What kind of ticket is this?"],
    ["a built button from before", press(`built:nothing:${BUTTON}`), "This button doesn't do anything anymore."],
  ])("%s", async (_what, use, answer) => {
    setUp(OWN_SERVER);
    expect(await answerTo(() => use(OWN_SERVER))).toBe(answer);
    expect(bot.reported).toEqual([]);
  });

  test("and still counts which commands are used", async () => {
    setUp(OWN_SERVER);
    bot.useCommand(OWN_SERVER, "ping");
    await bot.settle();
    expect(bot.tracked.map(({ event }) => event)).toEqual(["discord_command_used"]);
  });

  test("and leaves a button alone that a command is waiting for itself", async () => {
    setUp(OWN_SERVER);
    expect(await answerTo(() => bot.pressButton(OWN_SERVER, "privacy:delete"))).toBeUndefined();
  });
});

describe("in a direct message", () => {
  test.each([
    ["ping", "Pinging..."],
    ["link", "Your Discord account is not connected to StreamWizard yet."],
    ["clear", "This command can only be used in a server text channel."],
    ["voice-lock", "This only works in a server."],
  ])("/%s", async (name, answer) => {
    expect(await answerTo(() => bot.useCommand(null, name))).toBe(answer);
    expect(bot.tracked.map(({ event }) => event)).toEqual(["discord_command_used"]);
  });
});

describe("nobody's server", () => {
  test.each([...client.commands.values()].filter((command) => "description" in command.data).map(({ data }) => data.name))("/%s gets one line and nothing else", async (name) => {
    setUp(NOBODY);
    expect(await answerTo(() => bot.useCommand(NOBODY, name))).toBe(NOT_HERE);
    expect(wasPrivate()).toBe(true);
    expect(bot.trace(NOBODY)).toEqual(["discord POST /interactions"]);
  });

  test.each([
    ["the entry on a message", menu("Create ticket from message")],
    ["a command the bot doesn't have", slash("no-such-command")],
    ["the panel's button", press("ticket:create")],
    ["a claim", press(`ticket:claim:${ticketIdIn(NOBODY)}`)],
    ["a voice button", press("voice:invite")],
    ["a setup button", press("setup:welcome-channel-skip")],
    ["a built button", press(buttonCustomId("link_account", BUTTON))],
    ["a button nobody knows", press("something:else")],
    ["a form", (id: string) => bot.submitForm(id, "ticket:submit:bug")],
  ])("%s gets one line and nothing else", async (_what, use) => {
    setUp(NOBODY);
    expect(await answerTo(() => use(NOBODY))).toBe(NOT_HERE);
    expect(wasPrivate()).toBe(true);
    expect(bot.trace(NOBODY)).toEqual(["discord POST /interactions"]);
  });

  test("gets no suggestions", async () => {
    setUp(NOBODY);
    bot.typeCommand(NOBODY, "permissions", "command");
    await bot.settle();
    expect(bot.sent.map(({ body }) => (body as { data: unknown }).data)).toEqual([{ choices: [] }]);
  });
});

describe("a streamer's server", () => {
  const all = { switches: ON };
  const off = { switches: OFF, tickets: false };
  const ended = { row: ENDED };

  test.each([
    ["everything on", all, "voice-rename-block", "Only voice staff can block renames."],
    ["everything on", all, "clear", "You need Manage Messages to use this command."],
    ["everything on", all, "ping", "Pinging..."],
    ["voice off", off, "voice-rename-block", NOT_HERE],
    // Whoever still has a channel keeps control over it.
    ["voice off", off, "voice-lock", "This only works in a temporary voice channel. Join one, or run it from that channel's chat."],
    ["no plan", ended, "voice-rename-block", NOT_HERE],
    ["no plan", ended, "clear", NOT_HERE],
    ["no plan", ended, "voice-lock", "This only works in a temporary voice channel. Join one, or run it from that channel's chat."],
  ])("with %s: %# /%s", async (_what, link, name, answer) => {
    setUp(STREAMER, link);
    expect(await answerTo(() => bot.useCommand(STREAMER, name))).toBe(answer);
    expect(bot.tracked).toEqual([]);
  });

  test.each(OWN_ONLY)("doesn't have /%s", async (name) => {
    setUp(STREAMER, all);
    expect(await answerTo(() => bot.useCommand(STREAMER, name))).toBe(NOT_HERE);
  });

  test.each([
    ["rank", "analytics_members_enabled"],
    ["privacy", "analytics_members_enabled"],
    ["leaderboard", "analytics_leaderboard_enabled"],
  ])("has /%s only with %s", async (name, column) => {
    setUp(STREAMER, off);
    expect(await answerTo(() => bot.useCommand(STREAMER, name))).toBe(NOT_HERE);
    setUp(STREAMER, { switches: { ...OFF, [column]: true } });
    bot.forgetTraces();
    // It says that it is busy first, so there can be two answers.
    bot.useCommand(STREAMER, name, name === "privacy" ? [{ name: "info", type: 1, options: [] }] : []);
    await bot.settle();
    expect(bot.answers().length).toBeGreaterThan(0);
    expect(bot.answers()).not.toContain(NOT_HERE);
  });

  test.each([
    ["the panel's button, tickets on", all, "ticket:create", "What kind of ticket is this?"],
    ["the panel's button, tickets off", off, "ticket:create", NOT_HERE],
    ["the panel's button, no plan", ended, "ticket:create", NOT_HERE],
    ["a claim, tickets on", all, `ticket:claim:${ticketIdIn(STREAMER)}`, "Only staff can claim tickets."],
    ["a claim, tickets off", off, `ticket:claim:${ticketIdIn(STREAMER)}`, "Only staff can claim tickets."],
    ["a claim, no plan", ended, `ticket:claim:${ticketIdIn(STREAMER)}`, "Only staff can claim tickets."],
    ["a voice button, voice off", off, "voice:invite", "This channel is gone."],
    ["a setup button", all, "setup:welcome-channel-skip", NOT_HERE],
    ["our own link button", all, buttonCustomId("link_account", BUTTON), NOT_HERE],
  ])("%s", async (_what, link, customId, answer) => {
    setUp(STREAMER, link);
    expect(await answerTo(() => bot.pressButton(STREAMER, customId))).toBe(answer);
  });

  test.each([
    ["tickets on", all, "What kind of ticket is this?"],
    ["tickets off", off, "Ticketing isn't set up in this server yet."],
    ["no plan", ended, "Ticketing isn't set up in this server yet."],
  ])("/ticket new opens a ticket only where tickets may start: %s", async (_what, link, answer) => {
    setUp(STREAMER, link);
    expect(await answerTo(() => bot.useCommand(STREAMER, "ticket", [{ name: "new", type: 1, options: [] }]))).toBe(answer);
  });

  test("/permissions only suggests commands that work there", async () => {
    setUp(STREAMER, off);
    bot.typeCommand(STREAMER, "permissions", "command");
    await bot.settle();
    const { data } = bot.sent[0]!.body as { data: { choices: { value: string }[] } };
    const names = data.choices.map(({ value }) => value);
    expect(names).toContain("ping");
    expect(names).toContain("voice-lock");
    expect(names.filter((name) => OWN_ONLY.includes(name) || name === "voice-rename-block")).toEqual([]);
  });
});

test.each([
  ["our own server", OWN_SERVER],
  ["nobody's server", NOBODY],
])("a workflow button in %s gets one line and nothing else", async (_what, guildId) => {
  setUp(guildId);
  expect(await answerTo(() => bot.pressButton(guildId, workflowButtonCustomId(BUTTON, "Start")))).toBe(NOT_HERE);
  expect(wasPrivate()).toBe(true);
  expect(writes).toEqual([]);
});

describe("when the database can't say who may use a command", () => {
  test.each([
    ["a command in a streamer's server", STREAMER, slash("ping"), TRY_AGAIN, "permissions.load-role-config"],
    ["a command in our own server", OWN_SERVER, slash("ping"), TRY_AGAIN, "permissions.load-role-config"],
    ["a voice button", OWN_SERVER, press("voice:invite"), "Something went wrong with that.", "discord-bot voice: button"],
  ])("%s doesn't run", async (_what, guildId, use, answer, area) => {
    setUp(guildId, guildId === STREAMER ? { switches: ON } : undefined);
    invalidateGuildPermissionCache(guildId);
    outage.of = (name) => name === "discord_command_permissions";
    expect(await answerTo(() => use(guildId))).toBe(answer);
    expect(wasPrivate()).toBe(true);
    expect(bot.reported.map((report) => report.area)).toEqual([area]);
    // It isn't remembered: the next try works.
    outage.of = null;
    use(guildId);
    await bot.settle();
    expect(bot.answers()[1]).not.toBe(answer);
    expect(bot.reported).toHaveLength(1);
  });
});

describe("when the database can't say whose server it is", () => {
  beforeEach(() => {
    setUp(STREAMER, { switches: ON });
    outage.of = (name) => name === "discord_servers";
  });

  test.each([
    ["a command", slash("ping")],
    ["a button", press("ticket:create")],
  ])("%s asks to try again and is reported", async (_what, use) => {
    expect(await answerTo(() => use(STREAMER))).toBe(TRY_AGAIN);
    expect(wasPrivate()).toBe(true);
    expect(bot.reported.map(({ area }) => area)).toEqual(["discord-bot interactions: read access"]);
  });

  test("it isn't remembered: the next try works", async () => {
    await answerTo(() => bot.useCommand(STREAMER, "ping"));
    outage.of = null;
    bot.forgetTraces();
    expect(await answerTo(() => bot.useCommand(STREAMER, "ping"))).toBe("Pinging...");
  });
});

test("a feature that breaks says so instead of staying silent", async () => {
  setUp(OWN_SERVER);
  outage.of = (name) => name === "discord_ticket_settings" || name === "discord_ticket_categories";
  expect(await answerTo(() => bot.pressButton(OWN_SERVER, "ticket:create"))).toBeTruthy();
  expect(bot.reported).toHaveLength(1);
});
