import { beforeAll, beforeEach, describe, expect, setSystemTime, test } from "bun:test";
import { PermissionFlagsBits } from "discord.js";
import * as bot from "@/test/fake-bot";
import { fillServer, linkServer } from "@/test/fill-server";
import { outage } from "@/test/fake-database";

// The same things happen in our own server, in a streamer's server and in a
// server that is nobody's. All three have everything set up, so what the bot
// doesn't do there is because of whose server it is.

const client = await bot.startBot();
const { emitServerEvent } = await import("@/lib/server-log/emit");
const { forgetSelfActions } = await import("@/lib/server-log/self-actions");
const { dropServerCaches } = await import("./sync-server");
const { invalidateSettingsCache } = await import("@/lib/activity/activity-tracker");
const { invalidateLogSettingsCache } = await import("@/lib/log-channel/worker");
const { inviteTracker } = await import("@/modules/invites/live-tracker");
const { gateway, idsIn, MEMBER_ID, NEWCOMER_ID, OTHER_ID, OWN_SERVER } = bot;
const STREAMER = "90000000000000002";
const NOBODY = "90000000000000003";
/** Not the streamer's from the other tests: the bot goes on trying to save what it couldn't. */
const UNKNOWN = "90000000000000004";

type Happening = [what: string, act: (guildId: string) => void | Promise<void>];

const inTicket = (guildId: string) => ({ channel_id: idsIn(guildId).ticket });
const channelPayload = (guildId: string, id: string, name = "new") => ({ id, guild_id: guildId, type: 0, name, position: 1, permission_overwrites: [], parent_id: null });
const removed = (guildId: string, userId: string) => ({ guild_id: guildId, user: { id: userId, username: "gone", discriminator: "0" } });

const HAPPENINGS: Happening[] = [
  ["a message", (id) => gateway("MESSAGE_CREATE", bot.messagePayload(id))],
  ["a message in a ticket", (id) => gateway("MESSAGE_CREATE", bot.messagePayload(id, "hello", inTicket(id)))],
  [
    "a message is edited",
    async (id) => {
      const message = bot.messagePayload(id);
      gateway("MESSAGE_CREATE", message);
      await bot.settle();
      bot.forgetTraces();
      gateway("MESSAGE_UPDATE", { ...message, content: "hello again", edited_timestamp: new Date().toISOString() });
    },
  ],
  [
    "a message in a ticket is edited",
    async (id) => {
      const message = bot.messagePayload(id, "hello", inTicket(id));
      gateway("MESSAGE_CREATE", message);
      await bot.settle();
      bot.forgetTraces();
      gateway("MESSAGE_UPDATE", { ...message, content: "hello again", edited_timestamp: new Date().toISOString() });
    },
  ],
  ["a message is deleted", (id) => gateway("MESSAGE_DELETE", { id: "61000000000000001", channel_id: idsIn(id).general, guild_id: id })],
  ["a message in a ticket is deleted", (id) => gateway("MESSAGE_DELETE", { id: "61000000000000001", guild_id: id, ...inTicket(id) })],
  ["many messages are deleted", (id) => gateway("MESSAGE_DELETE_BULK", { ids: ["61000000000000001", "61000000000000002"], channel_id: idsIn(id).general, guild_id: id })],
  ["a reaction", (id) => gateway("MESSAGE_REACTION_ADD", { user_id: MEMBER_ID, message_author_id: OTHER_ID, channel_id: idsIn(id).general, message_id: "61000000000000001", guild_id: id, member: bot.memberPayload(id, MEMBER_ID), emoji: { id: null, name: "x" }, burst: false, type: 0 })],
  [
    "somebody joins",
    (id) => {
      bot.servers.get(id)!.members.set(NEWCOMER_ID, []);
      gateway("GUILD_MEMBER_ADD", bot.memberPayload(id, NEWCOMER_ID));
    },
  ],
  [
    "somebody accepts the rules",
    async (id) => {
      gateway("GUILD_MEMBER_UPDATE", bot.memberPayload(id, OTHER_ID, { pending: true }));
      await bot.settle();
      bot.forgetTraces();
      gateway("GUILD_MEMBER_UPDATE", bot.memberPayload(id, OTHER_ID, { pending: false }));
    },
  ],
  ["somebody gets a nickname and a role", (id) => gateway("GUILD_MEMBER_UPDATE", bot.memberPayload(id, OTHER_ID, { nick: "Nick", roles: [idsIn(id).memberRole] }))],
  ["somebody leaves", (id) => gateway("GUILD_MEMBER_REMOVE", removed(id, OTHER_ID))],
  ["somebody with an open ticket leaves", (id) => gateway("GUILD_MEMBER_REMOVE", removed(id, MEMBER_ID))],
  ["somebody is banned", (id) => gateway("GUILD_BAN_ADD", { guild_id: id, user: { id: OTHER_ID, username: "gone", discriminator: "0" } })],
  ["a channel is made", (id) => gateway("CHANNEL_CREATE", channelPayload(id, `${id}40`))],
  ["a channel is renamed", (id) => gateway("CHANNEL_UPDATE", { ...channelPayload(id, idsIn(id).general, "renamed") })],
  ["a channel is deleted", (id) => gateway("CHANNEL_DELETE", channelPayload(id, idsIn(id).general))],
  ["the channel of a ticket is deleted", (id) => gateway("CHANNEL_DELETE", channelPayload(id, idsIn(id).ticket))],
  ["a role is made", (id) => gateway("GUILD_ROLE_CREATE", { guild_id: id, role: bot.rolePayload(`${id}19`, 0n) })],
  ["a role is changed", (id) => gateway("GUILD_ROLE_UPDATE", { guild_id: id, role: bot.rolePayload(idsIn(id).memberRole, PermissionFlagsBits.SendMessages) })],
  ["a role is deleted", (id) => gateway("GUILD_ROLE_DELETE", { guild_id: id, role_id: idsIn(id).memberRole })],
  ["an invite is made", (id) => gateway("INVITE_CREATE", { guild_id: id, channel_id: idsIn(id).general, code: "abc", max_age: 0, max_uses: 0, temporary: false, uses: 0, created_at: new Date().toISOString() })],
  ["the server gets a new name", (id) => gateway("GUILD_UPDATE", { ...bot.serverPayload(id), name: "New name" })],
  ["people talk", async (id) => {
    gateway("VOICE_STATE_UPDATE", bot.voicePayload(id, MEMBER_ID, idsIn(id).talk));
    await bot.settle();
    gateway("VOICE_STATE_UPDATE", bot.voicePayload(id, OTHER_ID, idsIn(id).talk));
    await bot.settle();
    gateway("VOICE_STATE_UPDATE", bot.voicePayload(id, OTHER_ID, null));
  }],
  ["somebody joins the lobby", (id) => gateway("VOICE_STATE_UPDATE", bot.voicePayload(id, MEMBER_ID, idsIn(id).lobby))],
];

/** What our own server did before other servers could have the bot, in the order of fake-bot's trace(). It stays like this. */
const OWN: Record<string, string[]> = {
  "a message": ["database call increment_daily_activity"],
  "a message in a ticket": [
    "database call increment_daily_activity",
    "database call archive_ticket_message",
  ],
  "a message is edited": ["database log message.edited"],
  "a message in a ticket is edited": ["database update discord_ticket_messages"],
  "a message is deleted": ["database log message.deleted"],
  "a message in a ticket is deleted": ["database update discord_ticket_messages"],
  "many messages are deleted": ["database log message.bulk_deleted"],
  "a reaction": ["database call increment_daily_activity"],
  "somebody joins": [
    "database log member.joined",
    "database call record_guild_member_join",
    "discord PUT /guilds/<server>/members/70000000000000004/roles/<server>12",
    "discord POST /channels/<server>01/messages",
    "posthog discord_guild_joined",
  ],
  "somebody accepts the rules": ["discord PUT /guilds/<server>/members/70000000000000003/roles/<server>12"],
  "somebody gets a nickname and a role": ["database log member.nickname_changed", "database log member.roles_changed"],
  "somebody leaves": [
    "database call delete_discord_member_activity",
    "database log member.left",
  ],
  "somebody with an open ticket leaves": [
    "database call delete_discord_member_activity",
    "database log member.left",
    "database update discord_tickets",
    "database update discord_tickets",
    "database insert discord_ticket_events",
    "database log ticket.closed",
    "database log channel.deleted",
    "discord DELETE /channels/<server>05",
    "posthog support_ticket_closed",
  ],
  "somebody is banned": ["database log member.banned"],
  "a channel is made": ["database log channel.created"],
  "a channel is renamed": ["database log channel.updated"],
  "a channel is deleted": ["database log channel.deleted"],
  "the channel of a ticket is deleted": [
    "database update discord_tickets",
    "database update discord_tickets",
    "database insert discord_ticket_events",
    "database log ticket.closed",
    "database log channel.deleted",
    "posthog support_ticket_closed",
  ],
  "a role is made": ["database log role.created"],
  "a role is changed": ["database log role.updated"],
  "a role is deleted": ["database log role.deleted"],
  "an invite is made": ["database log invite.created"],
  "the server gets a new name": ["database log server.updated"],
  "people talk": [
    "database log voice.joined",
    "database log voice.joined",
    "database insert discord_voice_sessions",
    "database insert discord_voice_sessions",
    "database log voice.left",
    "database update discord_voice_sessions",
    "database update discord_voice_sessions",
  ],
  "somebody joins the lobby": [
    "database log voice.joined",
    "database insert discord_voice_channels",
    "database log channel.created",
    "discord POST /guilds/<server>/channels",
    "discord PATCH /guilds/<server>/members/70000000000000002",
    "discord POST /channels/<server>50/messages",
    "discord PUT /channels/<server>50/messages/pins/<message>",
  ],
};

/** Which linked viewers are in the server, and what happens to the roles they were given. */
const VIEWER_JOINS = ["database update discord_role_grants"];
const VIEWER_LEAVES = ["database delete discord_birthdays", "database delete discord_server_viewers", ...Array<string>(6).fill("database update discord_role_grants")];

/** What starts something, and what is left of it without a plan. */
const STARTS: Record<string, string[]> = { "an invite is made": [], "somebody joins": VIEWER_JOINS, "somebody accepts the rules": [], "somebody joins the lobby": [] };

/** What is left of it in a streamer's server with every switch on. Everything else does nothing there. */
const STREAMERS: Record<string, string[]> = {
  "a message in a ticket": ["database call archive_ticket_message"],
  "a message in a ticket is edited": ["database update discord_ticket_messages"],
  "a message in a ticket is deleted": ["database update discord_ticket_messages"],
  // The invite tracker forgets who it was.
  "somebody leaves": [...VIEWER_LEAVES, "database update discord_invite_joins"],
  "somebody with an open ticket leaves": [
    ...VIEWER_LEAVES,
    "database update discord_invite_joins",
    "database update discord_tickets",
    "database update discord_tickets",
    "database insert discord_ticket_events",
    "discord DELETE /channels/<server>05",
  ],
  "the channel of a ticket is deleted": [
    "database update discord_tickets",
    "database update discord_tickets",
    "database insert discord_ticket_events",
  ],
  "an invite is made": ["database insert discord_invite_links"],
  "the server gets a new name": ["database update discord_servers"],
  // The welcome and the join role are on, but no message and no role are chosen: the dashboard hears about both.
  "somebody joins": [...VIEWER_JOINS, "database insert discord_server_problems", "database insert discord_server_problems"],
  "somebody accepts the rules": ["database insert discord_server_problems", "database insert discord_server_problems"],
  // The bot of these tests may not post embeds, among others: the dashboard hears that too.
  "somebody joins the lobby": [
    "database insert discord_voice_channels",
    "database insert discord_server_problems",
    "discord POST /guilds/<server>/channels",
    "discord PATCH /guilds/<server>/members/70000000000000002",
    "discord POST /channels/<server>50/messages",
    "discord PUT /channels/<server>50/messages/pins/<message>",
  ],
};

function setUp(guildId: string): void {
  bot.inServer(guildId);
  fillServer(guildId);
  dropServerCaches(guildId);
  invalidateSettingsCache(guildId);
  invalidateLogSettingsCache();
  forgetSelfActions();
  // It looks a second after somebody joined, which is another test by then.
  inviteTracker.forget(guildId);
}

/** What the bot saved, sent and tracked. A new channel's id counts up, so it's always the first here. */
async function whatHappens(guildId: string, act: Happening[1]): Promise<string[]> {
  await act(guildId);
  await bot.settle();
  return bot.trace(guildId).map((line) => line.replace(/<server>[5-9]\d(?=\/)/, "<server>50"));
}

/** Who is in the server is kept up to date next to everything else that happens, so only the order within each of the two is fixed. */
const inOrder = (lines: string[]) => ({
  viewers: lines.filter((line) => /server_viewers|role_grants/.test(line)),
  rest: lines.filter((line) => !/server_viewers|role_grants/.test(line)),
});

beforeAll(async () => {
  bot.inServer(OWN_SERVER);
  fillServer(OWN_SERVER);
  // The log looks somebody's account up the first time it names them, and that changes the order of what is saved.
  for (const subjectDiscordId of [MEMBER_ID, OTHER_ID, NEWCOMER_ID]) {
    await emitServerEvent(client.guilds.cache.get(OWN_SERVER)!, "invite.deleted", { code: "abc", channel: null }, { store: "always", subjectDiscordId });
  }
});
beforeEach(() => {
  // Standing still: how many seconds somebody talked is saved too.
  setSystemTime(new Date("2026-12-24T12:00:00.000Z"));
  bot.resetBot();
});

describe("our own server does everything", () => {
  test.each(HAPPENINGS)("%s", async (what, act) => {
    setUp(OWN_SERVER);
    expect(await whatHappens(OWN_SERVER, act)).toEqual(OWN[what] ?? []);
    expect(bot.reported).toEqual([]);
  });
});

describe("a streamer's server gets its tickets and voice channels, and nothing goes to our log or analytics", () => {
  test.each(HAPPENINGS)("%s", async (what, act) => {
    linkServer(STREAMER);
    setUp(STREAMER);
    expect(inOrder(await whatHappens(STREAMER, act))).toEqual(inOrder(STREAMERS[what] ?? []));
    expect(bot.reported).toEqual([]);
  });
});

describe("a streamer's server without a plan finishes what is open and starts nothing", () => {
  test.each(HAPPENINGS)("%s", async (what, act) => {
    linkServer(STREAMER, { has_plan: false });
    setUp(STREAMER);
    expect(inOrder(await whatHappens(STREAMER, act))).toEqual(inOrder(STARTS[what] ?? STREAMERS[what] ?? []));
  });
});

test("a streamer who switched voice off gets no channel", async () => {
  linkServer(STREAMER, {}, { voice_enabled: false });
  setUp(STREAMER);
  expect(await whatHappens(STREAMER, (id) => gateway("VOICE_STATE_UPDATE", bot.voicePayload(id, MEMBER_ID, idsIn(id).lobby)))).toEqual([]);
});

describe("nobody's server gets nothing", () => {
  test.each(HAPPENINGS)("%s", async (_what, act) => {
    setUp(NOBODY);
    expect(await whatHappens(NOBODY, act)).toEqual([]);
    expect(bot.reported).toEqual([]);
  });
});

describe("a database that doesn't say whose server it is starts and undoes nothing", () => {
  test.each(HAPPENINGS)("%s", async (_what, act) => {
    linkServer(UNKNOWN);
    setUp(UNKNOWN);
    outage.of = (name) => name === "discord_servers";
    expect(await whatHappens(UNKNOWN, act)).toEqual([]);
  });
});

test("our staff's log takes nothing from another server, also not what it always keeps", async () => {
  linkServer(STREAMER);
  setUp(STREAMER);
  await emitServerEvent(client.guilds.cache.get(STREAMER)!, "invite.deleted", { code: "abc", channel: null }, { store: "always" });
  expect(bot.trace(STREAMER)).toEqual([]);
  setUp(OWN_SERVER);
  await emitServerEvent(client.guilds.cache.get(OWN_SERVER)!, "invite.deleted", { code: "abc", channel: null }, { store: "always" });
  expect(bot.trace(OWN_SERVER)).toEqual(["database log invite.deleted"]);
});

test("a voice channel the bot made goes when it is empty, whoever's server it is", async () => {
  linkServer(STREAMER);
  setUp(STREAMER);
  gateway("VOICE_STATE_UPDATE", bot.voicePayload(STREAMER, MEMBER_ID, idsIn(STREAMER).lobby));
  await bot.settle();
  const { path } = bot.sent.find(({ method, path }) => method === "POST" && path.endsWith("/messages"))!;
  const channelId = path.split("/")[2]!;
  gateway("CHANNEL_CREATE", { ...channelPayload(STREAMER, channelId), type: 2, bitrate: 64000 });
  gateway("VOICE_STATE_UPDATE", bot.voicePayload(STREAMER, MEMBER_ID, channelId));
  await bot.settle();

  bot.forgetTraces();
  dropServerCaches(STREAMER);
  outage.of = (name) => name === "discord_servers";
  gateway("VOICE_STATE_UPDATE", bot.voicePayload(STREAMER, MEMBER_ID, null));
  await bot.settle();
  expect(bot.sent.map(({ method, path }) => `${method} ${path}`)).toContain(`DELETE /channels/${channelId}`);
});
