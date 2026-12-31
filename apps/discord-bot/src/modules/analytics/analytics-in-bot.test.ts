import { afterAll, beforeEach, describe, expect, it, mock, spyOn } from "bun:test";
import { ChannelType, Collection, PermissionFlagsBits } from "discord.js";
import type { ServerActivity } from "@repo/supabase/queries/discord/servers/analytics";
import {
  BOT_ID,
  gateway,
  idsIn,
  inServer,
  MEMBER_ID,
  memberPayload,
  messagePayload,
  NEWCOMER_ID,
  OTHER_ID,
  OWNER_ID,
  OWN_SERVER,
  reported,
  resetBot,
  sent,
  servers,
  settle,
  startBot,
  useCommand,
  voicePayload,
} from "@/test/fake-bot";
import { functions, outage, rowsOf } from "@/test/fake-database";
import { fillServer, linkServer } from "@/test/fill-server";

// In the real bot: Discord's events come in, and what goes to the database is
// what the dashboard adds up.

const told: { type: string; payload: unknown }[] = [];
const realClient = await import("@repo/ws-client");
mock.module("@repo/ws-client", () => ({
  ...realClient,
  broadcastToUser: async (_userId: string, type: string, payload: unknown) => {
    told.push({ type, payload });
    return { ok: true };
  },
}));

const client = await startBot();
const { env } = await import("@/lib/env");
const { resetAnalytics, saveActivity, saveNews } = await import("./jobs");
const { activity } = await import("./counter");
const { analyticsFeature } = await import("./feature");
const { memberNamesRoute } = await import("./member-names");
const { addTempChannel, updateTempChannel } = await import("@/lib/voice/store");
const { forgetOpenTickets } = await import("@/lib/tickets/ticket-activity");
const { dropServerAccess } = await import("@/modules/servers/access");

let nextServer = 70;
let guildId: string;
let ids: ReturnType<typeof idsIn>;
let saved: { p_batch_id: string; p_at: string; p_servers: ServerActivity[] }[];
let now = Date.parse("2027-03-01T18:00:00.000Z");

const settings = () => rowsOf("discord_server_settings").find((row) => row.guild_id === guildId)!;
/** A minute goes by, and what was counted is saved. */
const round = () => saveActivity(client, (now += 60_000));
const savedNow = () => saved.at(-1)?.p_servers.find((server) => server.guild_id === guildId);
const channelsNow = () => Object.fromEntries((savedNow()?.channels ?? []).map(({ id, ...counts }) => [id, counts]));
const only = (counts: Partial<ServerActivity["channels"][number]>) => ({ messages: 0, reactions: 0, voice_seconds: 0, ...counts });

const write = (channel: string, patch: Record<string, unknown> = {}, id = guildId) =>
  gateway("MESSAGE_CREATE", messagePayload(id, "hi", { channel_id: channel, ...patch }));
const sit = (userId: string, channel: string | null, patch: Record<string, unknown> = {}) =>
  gateway("VOICE_STATE_UPDATE", { ...voicePayload(guildId, userId, channel), ...patch });
const setChannel = (id: string, type: ChannelType, extra: Record<string, unknown> = {}) =>
  gateway("CHANNEL_CREATE", { id, guild_id: guildId, type, name: "made", position: 0, parent_id: ids.category, permission_overwrites: [], ...extra });
const hiddenFrom = (roleId: string) => ({ id: roleId, type: 0, allow: "0", deny: String(PermissionFlagsBits.ViewChannel) });
const shownTo = (roleId: string) => ({ id: roleId, type: 0, allow: String(PermissionFlagsBits.ViewChannel), deny: "0" });

beforeEach(async () => {
  resetBot();
  resetAnalytics();
  saved = [];
  guildId = `900000000000000${nextServer++}`;
  ids = idsIn(guildId);
  functions.add_discord_activity = (args) => {
    saved.push(structuredClone(args) as (typeof saved)[number]);
    return true;
  };
  inServer(OWN_SERVER);
  inServer(guildId);
  linkServer(guildId);
  settings().analytics_enabled = true;
  await settle();
  await round();
  saved = [];
  told.length = 0;
  env.WS_SERVER_URL = "ws://ws-server.test";
});
afterAll(() => {
  delete env.WS_SERVER_URL;
});

describe("between two rounds", () => {
  const news = () => saveNews(client, (now += 5_000));

  it("saves what happened right away, and tells the dashboard", async () => {
    write(ids.general);
    await settle();
    await news();
    await settle();
    expect(savedNow()).toMatchObject({ seconds: 0, channels: [{ id: ids.general, ...only({ messages: 1 }) }] });
    expect(told).toEqual([{ type: "streamwizard.discord_activity", payload: { guild_id: guildId } }]);
  });

  it("asks and tells nothing when nothing happened, and leaves the time to the round", async () => {
    sit(MEMBER_ID, ids.talk);
    sit(OTHER_ID, ids.talk);
    await settle();
    await news();
    expect([saved, told]).toEqual([[], []]);
    await saveActivity(client, (now += 55_000));
    expect(savedNow()).toMatchObject({ seconds: 60, channels: [{ id: ids.talk, ...only({ voice_seconds: 120 }) }] });
  });

  it("doesn't keep trying while the database is away", async () => {
    write(ids.general);
    await settle();
    outage.of = (name) => name === "add_discord_activity";
    await expect(news()).rejects.toThrow();
    outage.of = null;
    write(ids.general);
    await settle();
    await news();
    expect([saved, told]).toEqual([[], []]);
    await round();
    expect(saved.map(({ p_servers }) => p_servers[0]?.channels[0]?.messages)).toEqual([1, 1]);
  });

  it("forgets what was left when it was switched off", async () => {
    write(ids.general);
    await settle();
    settings().analytics_enabled = false;
    dropServerAccess(guildId);
    await news();
    expect([saved, activity.busyServers()]).toEqual([[], []]);
  });
});

describe("messages and reactions", () => {
  it("count per channel and emoji, without who wrote them", async () => {
    write(ids.general);
    write(ids.general);
    gateway("MESSAGE_REACTION_ADD", { guild_id: guildId, channel_id: ids.general, message_id: "1", user_id: MEMBER_ID, emoji: { id: null, name: "x" } });
    await settle();
    await round();
    expect(savedNow()).toEqual({
      guild_id: guildId,
      seconds: 60,
      members: servers.get(guildId)!.members.size,
      joins: 0,
      leaves: 0,
      left_early: 0,
      replies: 0,
      files: 0,
      thread_messages: 0,
      voice_peak: 0,
      boosts: 0,
      channels: [{ id: ids.general, ...only({ messages: 2, reactions: 1 }) }],
      emoji: [{ emoji: "x", times: 1 }],
      people: [],
    });
    expect(JSON.stringify(saved)).not.toContain(MEMBER_ID);
  });

  it("know an answer and a picture, and the emoji of a server", async () => {
    write(ids.general, { type: 19, attachments: [{ id: "1", filename: "a.png", size: 1, url: "https://cdn.test/a.png", proxy_url: "https://cdn.test/a.png" }] });
    for (const emoji of [{ id: "7", name: "hi" }, { id: "8", name: "wave", animated: true }, { id: "9", name: null }]) {
      gateway("MESSAGE_REACTION_ADD", { guild_id: guildId, channel_id: ids.general, message_id: "1", user_id: MEMBER_ID, emoji });
    }
    await settle();
    await round();
    expect(savedNow()).toMatchObject({ replies: 1, files: 1, thread_messages: 0, emoji: [{ emoji: "<:hi:7>", times: 1 }, { emoji: "<a:wave:8>", times: 1 }] });
    expect(channelsNow()).toEqual({ [ids.general]: only({ messages: 1, reactions: 3 }) });
  });

  it("start at nothing again after every round, and a quiet one is sent too", async () => {
    write(ids.general);
    await settle();
    await round();
    await round();
    expect(savedNow()).toMatchObject({ seconds: 60, channels: [] });
  });

  it("leave out bots, webhooks and what Discord says itself", async () => {
    write(ids.general, { author: { id: BOT_ID, username: "bot", bot: true } });
    write(ids.general, { webhook_id: "5" });
    write(ids.general, { type: 7 });
    await settle();
    await round();
    expect(channelsNow()).toEqual({});
  });

  it("don't count when it is off, nor in our own server", async () => {
    settings().analytics_enabled = false;
    dropServerAccess(guildId);
    write(ids.general);
    write(idsIn(OWN_SERVER).general, {}, OWN_SERVER);
    await settle();
    await round();
    expect(savedNow()).toBeUndefined();
    expect(saved.flatMap(({ p_servers }) => p_servers).some(({ guild_id }) => guild_id === OWN_SERVER)).toBe(false);
  });
});

describe("which channels", () => {
  const PRIVATE = "555";

  it("leaves out a private one, until the streamer wants it", async () => {
    setChannel(PRIVATE, ChannelType.GuildText, { permission_overwrites: [hiddenFrom(guildId)] });
    write(PRIVATE);
    await settle();
    await round();
    expect(channelsNow()).toEqual({});

    rowsOf("discord_analytics_channels").push({ guild_id: guildId, channel_id: PRIVATE, counted: true });
    analyticsFeature.forget?.(guildId);
    write(PRIVATE);
    await settle();
    await round();
    expect(channelsNow()).toEqual({ [PRIVATE]: only({ messages: 1 }) });
  });

  it("counts one that opens with the role everybody gets", async () => {
    Object.assign(settings(), { join_role_enabled: true, join_role_id: ids.memberRole });
    dropServerAccess(guildId);
    setChannel(PRIVATE, ChannelType.GuildText, { permission_overwrites: [hiddenFrom(guildId), shownTo(ids.memberRole)] });
    write(PRIVATE);
    await settle();
    await round();
    expect(channelsNow()).toEqual({ [PRIVATE]: only({ messages: 1 }) });
  });

  it("leaves out one the streamer took out", async () => {
    rowsOf("discord_analytics_channels").push({ guild_id: guildId, channel_id: ids.general, counted: false });
    write(ids.general);
    await settle();
    await round();
    expect(channelsNow()).toEqual({});
  });

  it("counts a thread under its channel, and never a private thread", async () => {
    const thread = { guild_id: guildId, parent_id: ids.general, name: "thread", owner_id: MEMBER_ID, thread_metadata: { archived: false, locked: false, auto_archive_duration: 60, archive_timestamp: new Date(now).toISOString() } };
    gateway("THREAD_CREATE", { ...thread, id: "661", type: ChannelType.PublicThread });
    gateway("THREAD_CREATE", { ...thread, id: "662", type: ChannelType.PrivateThread });
    write("661");
    write("662");
    await settle();
    await round();
    expect(channelsNow()).toEqual({ [ids.general]: only({ messages: 1 }) });
  });
});

describe("voice", () => {
  it("adds up the time of everybody in a conversation", async () => {
    sit(MEMBER_ID, ids.talk);
    sit(OTHER_ID, ids.talk);
    await settle();
    await round();
    expect(channelsNow()).toEqual({ [ids.talk]: only({ voice_seconds: 120 }) });
    expect(savedNow()).toMatchObject({ voice_peak: 2, people: [] });
  });

  it("doesn't count somebody alone, muted, deafened or a bot", async () => {
    sit(MEMBER_ID, ids.talk);
    sit(OTHER_ID, ids.talk, { self_mute: true });
    sit(OWNER_ID, ids.talk, { self_deaf: true });
    sit(BOT_ID, ids.talk);
    await settle();
    await round();
    expect(channelsNow()).toEqual({});
  });
});

describe("a voice channel the bot made", () => {
  const MADE = "771";

  it("counts under its lobby, unless its owner hid it", async () => {
    rowsOf("discord_voice_hubs").push({ id: "hub", guild_id: guildId, lobby_channel_id: ids.lobby, created_at: "2026-01-01" });
    setChannel(MADE, ChannelType.GuildVoice, { bitrate: 64000, user_limit: 0 });
    await addTempChannel({ channel_id: MADE, guild_id: guildId, hub_id: "hub", owner_discord_user_id: MEMBER_ID, locked: false, hidden: false, banned_user_ids: [] });
    write(MADE);
    await settle();
    await round();
    expect(channelsNow()).toEqual({ [ids.lobby]: only({ messages: 1 }) });

    await updateTempChannel(MADE, { hidden: true });
    write(MADE);
    await settle();
    await round();
    expect(channelsNow()).toEqual({});
  });
});

describe("a ticket", () => {
  it("never counts, also when its channel is ticked", async () => {
    fillServer(guildId);
    rowsOf("discord_analytics_channels").push({ guild_id: guildId, channel_id: ids.ticket, counted: true });
    forgetOpenTickets(guildId);
    setChannel(ids.ticket, ChannelType.GuildText);
    write(ids.ticket);
    await settle();
    await round();
    expect(channelsNow()).toEqual({});
  });
});

describe("members", () => {
  it("counts who joins and who leaves", async () => {
    servers.get(guildId)!.members.set(NEWCOMER_ID, []);
    gateway("GUILD_MEMBER_ADD", memberPayload(guildId, NEWCOMER_ID));
    gateway("GUILD_MEMBER_REMOVE", { guild_id: guildId, user: { id: MEMBER_ID, username: "gone", discriminator: "0", avatar: null } });
    await settle();
    await round();
    expect(savedNow()).toMatchObject({ joins: 1, leaves: 1 });
  });
});

describe("per member", () => {
  const leave = (id: string) => gateway("GUILD_MEMBER_REMOVE", { guild_id: guildId, user: { id, username: "gone", discriminator: "0", avatar: null } });
  const saidNothing = () => rowsOf("discord_daily_activity").filter((row) => row.guild_id === guildId).map(({ user_id }) => user_id);

  beforeEach(() => {
    settings().analytics_members_enabled = true;
    dropServerAccess(guildId);
    for (const user_id of [MEMBER_ID, OTHER_ID]) rowsOf("discord_daily_activity").push({ guild_id: guildId, user_id, messages_sent: 1 });
  });

  it("adds up what somebody did in all channels together, when the streamer wants that", async () => {
    write(ids.general);
    gateway("MESSAGE_REACTION_ADD", { guild_id: guildId, channel_id: ids.general, message_id: "1", user_id: OTHER_ID, emoji: { id: null, name: "x" } });
    sit(MEMBER_ID, ids.talk);
    sit(OTHER_ID, ids.talk);
    await settle();
    await round();
    expect(savedNow()?.people).toEqual([
      { id: MEMBER_ID, ...only({ messages: 1, voice_seconds: 60 }) },
      { id: OTHER_ID, ...only({ reactions: 1, voice_seconds: 60 }) },
    ]);
  });

  it("erases who leaves, after what they still had was saved", async () => {
    write(ids.general);
    await settle();
    leave(MEMBER_ID);
    await settle();
    expect(saidNothing()).toEqual([MEMBER_ID, OTHER_ID]);
    await round();
    expect(savedNow()).toMatchObject({ people: [], leaves: 1, channels: [{ messages: 1 }] });
    expect(saidNothing()).toEqual([OTHER_ID]);
  });

  it("tries again to erase them when the database was away", async () => {
    leave(MEMBER_ID);
    await settle();
    outage.of = (name) => name === "discord_daily_activity";
    await round();
    expect(saidNothing()).toEqual([MEMBER_ID, OTHER_ID]);
    outage.of = null;
    await saveNews(client, now);
    expect(saidNothing()).toEqual([OTHER_ID]);
  });

  it("also erases them in a server whose plan ended", async () => {
    rowsOf("discord_servers").find((row) => row.guild_id === guildId)!.has_plan = false;
    dropServerAccess(guildId);
    leave(MEMBER_ID);
    await settle();
    await round();
    expect(saidNothing()).toEqual([OTHER_ID]);
  });

  it("gives the dashboard names, only of who is there", async () => {
    const guild = client.guilds.cache.get(guildId)!;
    guild.members.cache.delete(OTHER_ID);
    const fetch = spyOn(guild.members, "fetch").mockResolvedValue(new Collection() as never);
    const answer = await memberNamesRoute.answer({ client, guildId, id: undefined, json: { userIds: [OWNER_ID, OTHER_ID] } });
    expect(answer).toMatchObject({ status: 200, body: { members: [{ id: OWNER_ID, avatarUrl: expect.stringContaining("https://cdn.discordapp.com/") }] } });
    expect(fetch.mock.calls[0]![0]).toMatchObject({ user: [OTHER_ID] });
  });

  it("tells somebody their own numbers, and shows the list without pinging anybody", async () => {
    settings().analytics_leaderboard_enabled = true;
    settings().analytics_time_zone = "Europe/Amsterdam";
    dropServerAccess(guildId);
    const numbers = { messages: 12, reactions: 3, voice_seconds: 3600, active_days: 4 };
    functions.discord_analytics_member_rank = () => [{ ...numbers, messages_rank: 2, voice_rank: 1 }];
    functions.discord_analytics_top_members = () => [{ user_id: MEMBER_ID, ...numbers }, { user_id: OTHER_ID, ...numbers, messages: 20 }];
    sent.length = 0;
    useCommand(guildId, "rank");
    await settle();
    expect(JSON.stringify(sent)).toContain("12 (#2 here)");
    expect(sent[0]!.body).toMatchObject({ data: { flags: 64 } });
    sent.length = 0;
    useCommand(guildId, "leaderboard");
    await settle();
    expect(JSON.stringify(sent)).toContain(`🥇 <@${OTHER_ID}>: 20\\n🥈 <@${MEMBER_ID}>: 12`);
    expect(sent.at(-1)!.body).toMatchObject({ allowed_mentions: { parse: [] } });
  });
});

describe("when the database is away", () => {
  it("sends the same batch again, and then what came after it", async () => {
    write(ids.general);
    await settle();
    outage.of = (name) => name === "add_discord_activity";
    await expect(round()).rejects.toThrow();
    write(ids.general);
    await settle();
    outage.of = null;
    await round();
    expect(saved.map(({ p_servers }) => p_servers[0]?.channels[0]?.messages)).toEqual([1, 1]);
    expect(new Set(saved.map(({ p_batch_id }) => p_batch_id)).size).toBe(2);
  });

  it("gives up on a batch after an hour", async () => {
    outage.of = (name) => name === "add_discord_activity";
    await expect(round()).rejects.toThrow();
    outage.of = null;
    now += 61 * 60_000;
    await round();
    expect(saved.length).toBe(1);
    expect(saved[0]?.p_servers[0]?.seconds).toBe(120);
  });

  it("costs a message, and is reported once", async () => {
    outage.of = (name) => name === "discord_analytics_channels";
    analyticsFeature.forget?.(guildId);
    reported.length = 0;
    write(ids.general);
    write(ids.general);
    await settle();
    expect(reported.filter(({ area }) => area === "discord-bot analytics").length).toBe(1);
    expect(activity.take(guildId).channels).toEqual([]);
  });
});
