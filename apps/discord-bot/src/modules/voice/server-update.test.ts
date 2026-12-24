import { beforeEach, describe, expect, test } from "bun:test";
import { ChannelType, PermissionFlagsBits as Bit, type Guild } from "discord.js";
import * as bot from "@/test/fake-bot";
import { functions, outage, rowsOf, type Row } from "@/test/fake-database";
import { BOT_MAY, botMay, channels, goTo, hubRow, placeOf, problemsOf, refusal, refuse, requests, resetVoice, setUpServer } from "./fake-voice";

// What happens to voice in a streamer's server when nobody joins or leaves: a
// save on the dashboard, the bot starting, the hourly round, a channel that is
// deleted in Discord.

const client = await bot.startBot();
const { dropServerCaches, forgetServer, syncServer } = await import("@/modules/servers/sync-server");
const { idsIn, MEMBER_ID, OTHER_ID, reported } = bot;

let count = 0;
let server = "";
let guild: Guild;

const save = () => dropServerCaches(server);
const sync = async (...switchedOn: string[]) => {
  await syncServer(guild, switchedOn);
  await bot.settle();
};
const settings = (): Row => rowsOf("discord_server_settings").find((row) => row.guild_id === server)!;
const problemRows = () => rowsOf("discord_server_problems").filter((row) => row.guild_id === server && row.feature === "voice");
const voiceProblems = () => problemRows().map(({ code, subject_id }) => [code, subject_id]);
const storedChannel = (patch: Row = {}): Row => ({
  channel_id: `${server}77`,
  guild_id: server,
  hub_id: `hub-${server}`,
  owner_discord_user_id: MEMBER_ID,
  locked: false,
  hidden: false,
  banned_user_ids: [],
  created_at: "2026-01-01T00:00:00.000Z",
  ...patch,
});
const deleteInDiscord = (id: string, type: ChannelType) => bot.gateway("CHANNEL_DELETE", { id, guild_id: server, type, name: "gone", position: 0, permission_overwrites: [], parent_id: null });

beforeEach(() => {
  resetVoice();
  server = `9200000000000${String(++count).padStart(4, "0")}`;
  setUpServer(server, { switches: { welcome_enabled: false, join_role_enabled: false, invites_enabled: false } });
  guild = client.guilds.cache.get(server)!;
});

describe("the switch goes on", () => {
  test("who is already waiting in the lobby gets a channel", async () => {
    settings().voice_enabled = false;
    save();
    await goTo(server, MEMBER_ID, idsIn(server).lobby);
    await sync();
    expect(channels.size).toBe(0);

    settings().voice_enabled = true;
    save();
    await sync("voice");
    expect(channels.size).toBe(1);
    expect(placeOf(MEMBER_ID)).toBe([...channels.keys()][0]!);
  });

  test("the dashboard hears what is wrong before anybody joins", async () => {
    botMay(server, BOT_MAY & ~Bit.ManageChannels);
    rowsOf("discord_voice_hubs").push(hubRow(server, { id: "gone", lobby_channel_id: `${server}98` }));
    save();
    await sync("voice");
    expect(voiceProblems()).toEqual([
      ["missing_permission", `hub-${server}`],
      ["lobby_missing", "gone"],
    ]);
  });

  test("lobbies over the plan's limit are named", async () => {
    functions.discord_limits_for_user = () => ({ max_voice_hubs: 1 });
    rowsOf("discord_voice_hubs").push(hubRow(server, { id: "newer", lobby_channel_id: idsIn(server).talk }));
    save();
    await sync("voice");
    expect(voiceProblems()).toEqual([["over_limit", "newer"]]);
  });
});

describe("a round when nothing changed", () => {
  test("asks Discord nothing and writes nothing, with a channel open", async () => {
    await goTo(server, MEMBER_ID, idsIn(server).lobby);
    await sync();
    bot.forgetTraces();
    save();
    await sync();
    expect(bot.trace(server)).toEqual([]);
  });
});

test("a new staff role is put on the channels that are open", async () => {
  await goTo(server, MEMBER_ID, idsIn(server).lobby);
  const [id] = [...channels.keys()] as [string];
  rowsOf("discord_voice_hubs")[0]!.staff_role_ids = [idsIn(server).managerRole];
  save();
  bot.forgetTraces();
  await sync();
  expect(requests(`PATCH /channels/${id}`)).toHaveLength(1);
  expect(channels.get(id)!.permission_overwrites.map((rule) => rule.id)).toContain(idsIn(server).managerRole);
});

describe("problems go away", () => {
  test("once they are fixed and something is saved", async () => {
    botMay(server, BOT_MAY & ~Bit.ManageChannels);
    save();
    await sync();
    expect(problemsOf(server)).toEqual(["missing_permission"]);
    botMay(server, BOT_MAY);
    save();
    await sync();
    expect(problemsOf(server)).toEqual([]);
  });

  test("with the lobby they are about", async () => {
    deleteInDiscord(idsIn(server).lobby, ChannelType.GuildVoice);
    await bot.settle();
    expect(voiceProblems()).toEqual([["lobby_missing", `hub-${server}`]]);
    rowsOf("discord_voice_hubs").length = 0;
    save();
    await sync();
    expect(problemsOf(server)).toEqual([]);
  });

  test("not while the lobbies can't be read: that isn't a yes", async () => {
    botMay(server, BOT_MAY & ~Bit.ManageChannels);
    save();
    await sync();
    outage.of = (name) => name === "discord_voice_hubs";
    save();
    await sync();
    expect(problemsOf(server)).toEqual(["missing_permission"]);
    expect(reported.length).toBeGreaterThan(0);
  });
});

test("a deleted channel that is no lobby says nothing", async () => {
  deleteInDiscord(idsIn(server).general, ChannelType.GuildText);
  await bot.settle();
  expect(problemsOf(server)).toEqual([]);
});

describe("channels nobody told this process about", () => {
  // The other process of a deploy made it, and everybody has left it since.
  const orphan = () => {
    const channel = { id: `${server}77`, guild_id: server, type: ChannelType.GuildVoice, name: "orphan", parent_id: null, permission_overwrites: [] };
    channels.set(channel.id, channel);
    bot.gateway("CHANNEL_CREATE", { ...channel, position: 1, bitrate: 64000, user_limit: 0 });
    rowsOf("discord_voice_channels").push(storedChannel());
  };

  test("an empty one is deleted, also with the switch off and without a plan", async () => {
    settings().voice_enabled = false;
    rowsOf("discord_servers").find((row) => row.guild_id === server)!.has_plan = false;
    save();
    orphan();
    await sync();
    expect(channels.size).toBe(0);
    expect(rowsOf("discord_voice_channels")).toEqual([]);
  });

  test("one that Discord doesn't have any more is forgotten", async () => {
    rowsOf("discord_voice_channels").push(storedChannel());
    await sync();
    expect(rowsOf("discord_voice_channels")).toEqual([]);
    expect(requests()).toEqual([]);
  });

  test("one the bot may not delete is named, until it can", async () => {
    orphan();
    refuse.with = (method) => (method === "DELETE" ? refusal(403, 50013) : null);
    await sync();
    expect(voiceProblems()).toEqual([["cannot_delete", ""]]);
    expect(rowsOf("discord_voice_channels")).toHaveLength(1);
    expect(reported).toEqual([]);

    refuse.with = null;
    await sync();
    expect(channels.size).toBe(0);
    expect(problemsOf(server)).toEqual([]);
  });

  test("during an outage at Discord nothing is taken for gone", async () => {
    rowsOf("discord_voice_channels").push(storedChannel());
    bot.gateway("GUILD_DELETE", { id: server, unavailable: true });
    guild.available = false;
    await sync();
    expect(rowsOf("discord_voice_channels")).toHaveLength(1);
  });
});

test("the bot is out of the server: nothing it remembered is used when it comes back", async () => {
  await goTo(server, MEMBER_ID, idsIn(server).lobby);
  await goTo(server, OTHER_ID, null);
  forgetServer(server);
  rowsOf("discord_voice_hubs").length = 0;
  await goTo(server, OTHER_ID, idsIn(server).lobby);
  expect(channels.size).toBe(1);
});
