import { beforeAll, beforeEach, describe, expect, test } from "bun:test";
import * as bot from "@/test/fake-bot";
import { rowsOf } from "@/test/fake-database";
import { letEmbed, posted, resetMessages } from "@/test/fake-messages";
import { linkServer } from "@/test/fill-server";
import { createMessage, roleButtonCustomId } from "@repo/discord-message";
import type { Client } from "discord.js";

// The welcome, the join role, the role buttons and the link message as the
// running bot has them: through Discord's events and the dashboard's calls.

const { FEATURES } = await import("@/modules/features");
const { dropServerCaches, syncServer } = await import("@/modules/servers/sync-server");
const { resetPresses } = await import("@/modules/role-buttons/press-limits");

const SERVER = "10000000000000004";
const ids = bot.idsIn(SERVER);
const welcomeMessage = () =>
  createMessage([{ type: "embed", title: "", description: "Hi {user}", color: 1, fields: [], footer: "" }]);

let client: Client<true>;

/** A streamer's server with the welcome and the join role set up, and changes to that. */
function setUp({ server = {}, settings = {} }: { server?: object; settings?: object } = {}): void {
  linkServer(
    SERVER,
    { ...server },
    {
      welcome_channel_id: ids.general,
      welcome_message: JSON.parse(JSON.stringify(welcomeMessage())),
      welcome_texts: [],
      join_role_id: ids.memberRole,
      live_role_id: null,
      link_channel_id: null,
      link_message_id: null,
      ...settings,
    },
  );
  dropServerCaches(SERVER);
}

async function join(patch: Record<string, unknown> = {}): Promise<void> {
  bot.servers.get(SERVER)!.members.set(bot.NEWCOMER_ID, []);
  bot.gateway("GUILD_MEMBER_ADD", bot.memberPayload(SERVER, bot.NEWCOMER_ID, patch));
  await bot.settle();
}

/** What the dashboard asks the bot. */
async function ask(path: string, json: unknown) {
  const route = FEATURES.flatMap(({ serverRoutes = [] }) => serverRoutes).find((one) => one.path === path);
  if (!route) throw new Error(`The bot has no route ${path}`);
  return route.answer({ client, guildId: SERVER, id: undefined, json });
}

const problems = () =>
  rowsOf("discord_server_problems")
    .map((row) => `${row.feature}:${row.code}`)
    .sort();

beforeAll(async () => {
  client = await bot.startBot();
});
beforeEach(async () => {
  await bot.settle();
  bot.resetBot();
  resetMessages();
  resetPresses();
  bot.inServer(SERVER);
  letEmbed(SERVER, true);
  await bot.settle();
  bot.forgetTraces();
});

describe("somebody joins a streamer's server", () => {
  test("they get the role and the message", async () => {
    setUp();
    await join();
    expect(bot.membersWith(SERVER, ids.memberRole)).toEqual([bot.NEWCOMER_ID]);
    expect(posted.map(({ body }) => body.content)).toEqual([`<@${bot.NEWCOMER_ID}>`]);
    expect(bot.reported).toEqual([]);
  });

  test("with rules to accept they get both after that, once", async () => {
    setUp();
    await join({ pending: true });
    expect(posted).toEqual([]);
    expect(bot.membersWith(SERVER, ids.memberRole)).toEqual([]);

    bot.gateway("GUILD_MEMBER_UPDATE", bot.memberPayload(SERVER, bot.NEWCOMER_ID, { pending: false }));
    await bot.settle();
    bot.gateway("GUILD_MEMBER_UPDATE", bot.memberPayload(SERVER, bot.NEWCOMER_ID, { pending: false, nick: "New" }));
    await bot.settle();
    expect(posted).toHaveLength(1);
    expect(bot.membersWith(SERVER, ids.memberRole)).toEqual([bot.NEWCOMER_ID]);
  });

  describe("somebody was still at the rules when the bot restarted", () => {
    /** They aren't in the bot's memory. Only the member list, read after the start, knows them. */
    async function restart(waits: boolean): Promise<void> {
      setUp();
      bot.servers.get(SERVER)!.members.set(bot.NEWCOMER_ID, []);
      await readList(waits);
      expect(client.guilds.cache.get(SERVER)!.members.cache.has(bot.NEWCOMER_ID)).toBe(false);
      bot.forgetTraces();
    }
    /** After a start and every hour. */
    async function readList(waits: boolean): Promise<void> {
      const { members } = bot.servers.get(SERVER)!;
      const page = [...members.keys()].map((id) => bot.memberPayload(SERVER, id, { pending: waits && id === bot.NEWCOMER_ID }));
      const usual = bot.discordAnswers.with;
      bot.discordAnswers.with = (method, path) =>
        path.startsWith(`/guilds/${SERVER}/members?`) && path.endsWith("after=0") ? Response.json(page) : (usual?.(method, path) ?? null);
      await syncServer(client.guilds.cache.get(SERVER)!);
      await bot.settle();
    }
    const change = async (patch: Record<string, unknown>) => {
      bot.gateway("GUILD_MEMBER_UPDATE", bot.memberPayload(SERVER, bot.NEWCOMER_ID, patch));
      await bot.settle();
    };

    test("they get both when they are through, once", async () => {
      await restart(true);
      await change({ pending: false });
      await change({ pending: false, nick: "New" });
      expect(posted.map(({ body }) => body.content)).toEqual([`<@${bot.NEWCOMER_ID}>`]);
      expect(bot.membersWith(SERVER, ids.memberRole)).toEqual([bot.NEWCOMER_ID]);
    });

    test("not for another change while they still wait", async () => {
      await restart(true);
      await change({ pending: true, nick: "New" });
      expect(bot.sent).toEqual([]);
      await change({ pending: false, nick: "New" });
      expect(posted).toHaveLength(1);
    });

    test("they don't get them again after an outage, which empties the bot's memory", async () => {
      setUp();
      await join({ pending: true });
      await readList(true);
      await change({ pending: false });
      expect(posted).toHaveLength(1);
      bot.gateway("GUILD_DELETE", { id: SERVER, unavailable: true });
      bot.gateway("GUILD_CREATE", { ...bot.serverPayload(SERVER), members: [bot.memberPayload(SERVER, bot.BOT_ID)] });
      await bot.settle();
      await change({ pending: false, nick: "New" });
      expect(bot.sent.map(({ method }) => method)).toEqual(["PUT", "POST"]);
    });

    test("a change to somebody who was through already is no arrival", async () => {
      await restart(false);
      await change({ pending: false, nick: "New" });
      expect(bot.sent).toEqual([]);
    });
  });

  test.each([
    ["with both switches off", { settings: { welcome_enabled: false, join_role_enabled: false } }],
    ["without a plan", { server: { has_plan: false } }],
  ])("%s nothing happens", async (_what, how) => {
    setUp(how);
    await join();
    expect(bot.sent).toEqual([]);
    expect(problems()).toEqual([]);
  });
});

describe("after a save", () => {
  test("the dashboard hears what is wrong before anybody joins or presses", async () => {
    const button = createMessage([
      { type: "buttons", buttons: [{ kind: "role", label: "Mod", roleId: ids.managerRole, style: "primary" }] },
    ]);
    rowsOf("discord_built_messages").push({
      id: "m",
      guild_id: SERVER,
      draft: button,
      published: button,
      channel_id: ids.general,
      message_ids: ["1"],
    });
    setUp({ settings: { welcome_channel_id: ids.lobby, join_role_id: ids.managerRole } });
    await syncServer(client.guilds.cache.get(SERVER)!, ["welcome"]);
    expect(problems()).toEqual(["join_role:role_too_powerful", "messages:role_too_powerful", "welcome:channel_gone"]);
    expect(bot.sent).toEqual([]);

    Object.assign(rowsOf("discord_server_settings")[0]!, {
      welcome_channel_id: ids.general,
      join_role_id: ids.memberRole,
    });
    rowsOf("discord_built_messages").length = 0;
    dropServerCaches(SERVER);
    await syncServer(client.guilds.cache.get(SERVER)!);
    expect(problems()).toEqual([]);
  });

  test.each([
    [
      "switched off",
      { settings: { welcome_enabled: false, join_role_enabled: false, welcome_channel_id: null, join_role_id: null } },
    ],
    ["without a plan", { server: { has_plan: false }, settings: { welcome_channel_id: null, join_role_id: null } }],
  ])("nothing is checked that is %s", async (_what, how) => {
    setUp(how);
    await syncServer(client.guilds.cache.get(SERVER)!);
    expect(problems()).toEqual([]);
  });
});

test("a role button works in an active server, and not without a plan", async () => {
  const message = createMessage([
    { type: "buttons", buttons: [{ kind: "role", label: "Pings", roleId: ids.memberRole, style: "primary" }] },
  ]);
  const element = message.elements[0]!;
  const customId = roleButtonCustomId(element.type === "buttons" ? element.buttons[0]!.id : "", ids.memberRole);
  rowsOf("discord_built_messages").push({
    id: "m",
    guild_id: SERVER,
    draft: message,
    published: message,
    channel_id: ids.general,
    message_ids: ["1"],
  });

  setUp({ server: { has_plan: false } });
  bot.pressButton(SERVER, customId);
  await bot.settle();
  expect(bot.answers()).toEqual(["This doesn't work in this server."]);
  // That press came with the wrong roles for the bot, so it gets its own back.
  bot.gateway("GUILD_MEMBER_UPDATE", bot.memberPayload(SERVER, bot.BOT_ID));

  rowsOf("discord_servers")[0]!.has_plan = true;
  dropServerCaches(SERVER);
  await syncServer(client.guilds.cache.get(SERVER)!);
  bot.forgetTraces();
  bot.pressButton(SERVER, customId);
  await bot.settle();
  expect(bot.sent.filter(({ path }) => path.startsWith("/interactions/"))).toHaveLength(1);
});

describe("the button under the rules", () => {
  const RULES = "33333333-3333-4333-8333-333333333333";
  const agrees = { join_role_enabled: true, join_role_after_rules: true, rules_message_id: RULES, rules_button_text: null };
  async function pressAgree(): Promise<void> {
    // Without the member of the message, which would give the bot itself other roles.
    const { member: _member, ...message } = bot.messagePayload(SERVER);
    bot.pressButton(SERVER, "rules:agree", { message: { ...message, author: { ...(message.author as object), id: bot.BOT_ID, bot: true } } });
    await bot.settle();
  }
  /** What whoever pressed it reads, once the bot is done. */
  const told = () => bot.sent.filter(({ method, path }) => method === "PATCH" && path.startsWith("/webhooks/")).map(({ body }) => (body as { content: string }).content);
  function saveRules(settings: object = {}): void {
    const rules = createMessage([{ type: "embed", title: "Rules", description: "Be kind.", color: 1, fields: [], footer: "" }]);
    rowsOf("discord_built_messages").push({ id: RULES, guild_id: SERVER, draft: rules, published: null, channel_id: null, message_ids: [] });
    setUp({ settings: { ...agrees, ...settings } });
  }
  const post = async (id: string) => {
    const route = FEATURES.flatMap(({ serverRoutes = [] }) => serverRoutes).find((one) => one.path === "/messages/:id/publish")!;
    return route.answer({ client, guildId: SERVER, id, json: { channelId: ids.general } });
  };
  const buttons = () => posted.flatMap(({ body }) => (body.components as { components: { label: string; custom_id: string }[] }[]).flatMap((row) => row.components));

  test("is posted with the rules, with the text they picked, and goes when the role no longer waits", async () => {
    saveRules({ rules_button_text: "Akkoord" });
    expect(await post(RULES)).toMatchObject({ status: 200 });
    expect(buttons()).toMatchObject([{ label: "Akkoord", custom_id: "rules:agree" }]);
    rowsOf("discord_server_settings")[0]!.join_role_after_rules = false;
    expect(await post(RULES)).toMatchObject({ status: 200 });
    expect(posted).toHaveLength(1);
    expect(buttons()).toEqual([]);
  });

  test("isn't under another message", async () => {
    saveRules({ rules_message_id: null });
    await post(RULES);
    expect(buttons()).toEqual([]);
  });

  test("gives the role once, and a second press keeps it", async () => {
    saveRules();
    await pressAgree();
    expect(bot.membersWith(SERVER, ids.memberRole)).toHaveLength(1);
    expect(told()).toEqual([`Thanks! You have the <@&${ids.memberRole}> role now.`]);
    resetPresses();
    await pressAgree();
    expect(bot.membersWith(SERVER, ids.memberRole)).toHaveLength(1);
    expect(told().at(-1)).toBe("You already agreed. You have your role.");
  });

  test("also gives the role of the link they came in with", async () => {
    saveRules();
    const { managerRole } = ids;
    bot.gateway("GUILD_ROLE_UPDATE", { guild_id: SERVER, role: bot.rolePayload(managerRole, 0n) });
    rowsOf("discord_invite_links").push({ guild_id: SERVER, code: "bio", name: null, source: "discord", gone_at: null });
    rowsOf("discord_invite_extras").push({ guild_id: SERVER, code: "bio", role_id: managerRole, welcome_text: null });
    rowsOf("discord_invite_joins").push({ guild_id: SERVER, code: "bio", discord_user_id: bot.MEMBER_ID, joined_at: "2026-01-01T00:00:00.000Z", left_at: null });
    await pressAgree();
    expect(bot.membersWith(SERVER, managerRole)).toEqual([bot.MEMBER_ID]);
    expect(told()).toEqual([`Thanks! You have the <@&${ids.memberRole}> role now.`]);
  });

  test("still answers while the role is off", async () => {
    saveRules({ join_role_enabled: false });
    await pressAgree();
    expect(bot.membersWith(SERVER, ids.memberRole)).toEqual([]);
    expect(told()).toEqual(["Thanks for reading the rules."]);
  });

  test("says so when the bot can't give the role, there and on the dashboard", async () => {
    saveRules({ join_role_id: ids.managerRole });
    await pressAgree();
    expect(told().at(-1)).toContain("can't give you your role right now");
    expect(problems()).toEqual(["join_role:role_too_powerful"]);
  });
});

test("a role button does nothing in our own server", async () => {
  const own = bot.idsIn(bot.OWN_SERVER);
  bot.inServer(bot.OWN_SERVER);
  bot.pressButton(bot.OWN_SERVER, roleButtonCustomId("11111111-1111-4111-8111-111111111111", own.memberRole));
  await bot.settle();
  expect(bot.answers()).toEqual(["This doesn't work in this server."]);
  expect(bot.membersWith(bot.OWN_SERVER, own.memberRole)).toEqual([]);
});

describe("what the dashboard asks", () => {
  test("the test welcome works before the switch is on", async () => {
    setUp({ settings: { welcome_enabled: false } });
    expect(await ask("/welcome-test", {})).toEqual({ status: 200, body: { ok: true, channelId: ids.general } });
    expect(posted).toHaveLength(1);
    rowsOf("discord_server_settings")[0]!.welcome_message = null;
    expect(await ask("/welcome-test", {})).toMatchObject({ status: 404, body: { code: "not_found" } });
  });

  test("the link message is posted and taken away", async () => {
    setUp();
    expect(await ask("/link-panel", { channelId: ids.general })).toEqual({
      status: 200,
      body: { ok: true, channelId: ids.general, messageId: posted[0]!.id },
    });
    expect(await ask("/link-panel", { channelId: null })).toEqual({
      status: 200,
      body: { ok: true, channelId: null, messageId: null },
    });
    expect(await ask("/link-panel", { channelId: "somewhere" })).toMatchObject({ status: 400 });
  });

  test("without a plan it can be taken away, not posted", async () => {
    setUp({
      server: { has_plan: false },
      settings: { link_channel_id: ids.general, link_message_id: "61000000000000001" },
    });
    expect(await ask("/link-panel", { channelId: ids.general })).toMatchObject({
      status: 409,
      body: { code: "ended" },
    });
    expect(await ask("/link-panel", { channelId: null })).toMatchObject({ status: 200 });
    expect(rowsOf("discord_server_settings")[0]).toMatchObject({ link_channel_id: null, link_message_id: null });
    expect(await ask("/welcome-test", {})).toMatchObject({ status: 409, body: { code: "ended" } });
  });
});
