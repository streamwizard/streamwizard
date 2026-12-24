import { afterAll, beforeEach, describe, expect, mock, spyOn, test } from "bun:test";
import { DiscordPermission } from "@repo/discord-api/permissions";
import * as stats from "@repo/supabase/queries/discord/servers/stat-channels";
import * as voice from "@repo/supabase/queries/discord/voice";
import { botMay, BOT, ELSEWHERE, GUILD, IN_SERVER, refused, streamerWithServer } from "../../../test/discord-server-action";

const realCache = { ...(await import("next/cache")) };
mock.module("next/cache", () => ({ ...realCache, revalidatePath: () => {} }));
const streamer = streamerWithServer();
const listHubs = spyOn(voice, "listVoiceHubs");
const createHub = spyOn(voice, "createVoiceHub");
const updateHub = spyOn(voice, "updateVoiceHub");
const deleteHub = spyOn(voice, "deleteVoiceHub");
const getStaff = spyOn(voice, "getVoiceSettings");
const saveStaff = spyOn(voice, "upsertVoiceSettings");
const listStats = spyOn(stats, "listStatChannels");
const createStat = spyOn(stats, "createStatChannel");
const updateStat = spyOn(stats, "updateStatChannel");
const deleteStat = spyOn(stats, "deleteStatChannel");
const spies = [listHubs, createHub, updateHub, deleteHub, getStaff, saveStaff, listStats, createStat, updateStat, deleteStat];
afterAll(() => {
  for (const spy of spies) spy.mockRestore();
  streamer.restore();
  mock.module("next/cache", () => realCache);
});

const { deleteDiscordVoiceLobby, saveDiscordVoiceLobby, saveDiscordVoiceStaff } = await import("./voice");
const { addDiscordStatChannel, deleteDiscordStatChannel, saveDiscordStatChannel } = await import("./stats");

const LOBBY = "4a1f0c2e-8b7d-4c3a-9e5f-1d2c3b4a5e70";
const STAT = "4a1f0c2e-8b7d-4c3a-9e5f-1d2c3b4a5e71";
const { ViewChannel, Connect, ManageChannels } = DiscordPermission;
const hub = (changed: object = {}) => ({ id: LOBBY, lobby_channel_id: IN_SERVER.voice, category_id: null, ...changed }) as never;

beforeEach(() => {
  streamer.reset({ voice_enabled: false, stats_enabled: false });
  for (const spy of spies) spy.mockReset();
  listHubs.mockResolvedValue([]);
  createHub.mockResolvedValue(hub());
  updateHub.mockResolvedValue(hub());
  deleteHub.mockResolvedValue(true);
  getStaff.mockResolvedValue(null);
  saveStaff.mockResolvedValue(undefined);
  listStats.mockResolvedValue([]);
  createStat.mockResolvedValue({ id: STAT } as never);
  updateStat.mockResolvedValue({ id: STAT } as never);
  deleteStat.mockResolvedValue(undefined);
  streamer.discord.answer(botMay(IN_SERVER.otherVoice, ViewChannel, Connect, ManageChannels));
});

describe("a voice lobby", () => {
  const wanted = { guildId: GUILD, channelId: IN_SERVER.voice, categoryId: null, nameTemplate: "{username}'s room", userLimit: null, remember: true };

  test("the first one switches voice on", async () => {
    expect(await saveDiscordVoiceLobby(wanted)).toEqual({ success: true, botKnows: true, switchedOn: true });
    expect(createHub.mock.calls[0]?.[2]).toEqual({
      lobby_channel_id: IN_SERVER.voice,
      category_id: null,
      name_template: "{username}'s room",
      default_user_limit: 0,
      remember_owner_settings: true,
      staff_role_ids: null,
    });
    expect(streamer.saveSettings.mock.calls[0]?.[2]).toEqual({ voice_enabled: true });
    expect(streamer.refresh).toHaveBeenCalledWith(GUILD, { switchedOn: ["voice"] });
  });

  test("a later one leaves the switch as they set it", async () => {
    listHubs.mockResolvedValue([hub({ lobby_channel_id: IN_SERVER.otherVoice })]);
    expect(await saveDiscordVoiceLobby(wanted)).toEqual({ success: true, botKnows: true, switchedOn: false });
    expect(streamer.saveSettings).not.toHaveBeenCalled();
  });

  test("takes only a voice channel and a category of this server", async () => {
    for (const change of [{ channelId: IN_SERVER.text }, { channelId: ELSEWHERE }, { categoryId: ELSEWHERE }, { categoryId: IN_SERVER.voice }]) {
      expect(await saveDiscordVoiceLobby({ ...wanted, ...change })).toMatchObject({ success: false });
    }
    expect(createHub).not.toHaveBeenCalled();
  });

  test("one voice channel is one lobby", async () => {
    listHubs.mockResolvedValue([hub()]);
    expect(await saveDiscordVoiceLobby(wanted)).toMatchObject({ success: false, error: expect.stringContaining("already a lobby") });
    expect(await saveDiscordVoiceLobby({ ...wanted, lobbyId: LOBBY })).toMatchObject({ success: true });
  });

  test("a channel that shows a number can't become a lobby, one that was both can still be changed", async () => {
    listStats.mockResolvedValue([{ channel_id: IN_SERVER.voice }] as never);
    expect(await saveDiscordVoiceLobby(wanted)).toMatchObject({ success: false, error: expect.stringContaining("shows a number") });
    expect(createHub).not.toHaveBeenCalled();
    listHubs.mockResolvedValue([hub()]);
    expect(await saveDiscordVoiceLobby({ ...wanted, lobbyId: LOBBY })).toMatchObject({ success: true });
  });

  test("changing the name works while Discord is down, and leaves the roles of a lobby alone", async () => {
    listHubs.mockResolvedValue([hub()]);
    streamer.look.mockResolvedValue({ status: "not_answering" });
    expect(await saveDiscordVoiceLobby({ ...wanted, lobbyId: LOBBY, userLimit: 5 })).toMatchObject({ success: true });
    expect(updateHub.mock.calls[0]?.slice(1, 3)).toEqual([GUILD, LOBBY]);
    expect(updateHub.mock.calls[0]?.[3]).toMatchObject({ default_user_limit: 5 });
    expect(updateHub.mock.calls[0]?.[3]).not.toHaveProperty("staff_role_ids");
    expect(streamer.clear).not.toHaveBeenCalled();
  });

  test("refuses a name with something the bot can't fill in, and more places than Discord has", async () => {
    for (const change of [{ nameTemplate: "{game} room" }, { nameTemplate: " " }, { userLimit: 0 }, { userLimit: 100 }]) {
      expect(await saveDiscordVoiceLobby({ ...wanted, ...change })).toMatchObject({ success: false });
    }
  });

  test("deleting one takes its problems along and tells the bot", async () => {
    expect(await deleteDiscordVoiceLobby({ guildId: GUILD, lobbyId: LOBBY })).toEqual({ success: true, botKnows: true });
    expect(deleteHub.mock.calls[0]?.slice(1)).toEqual([GUILD, LOBBY]);
    expect(streamer.clear.mock.calls[0]?.[1]).toEqual({ guildId: GUILD, feature: "voice", subjectId: LOBBY });
    expect(streamer.refresh).toHaveBeenCalledTimes(1);
  });
});

describe("saveDiscordVoiceStaff", () => {
  test("a deleted role that was saved can stay, a new one has to exist", async () => {
    getStaff.mockResolvedValue({ staff_role_ids: [ELSEWHERE] } as never);
    expect(await saveDiscordVoiceStaff({ guildId: GUILD, staffRoleIds: [ELSEWHERE, IN_SERVER.role, IN_SERVER.role] })).toMatchObject({ success: true });
    expect(saveStaff.mock.calls[0]?.[2]).toEqual({ staff_role_ids: [ELSEWHERE, IN_SERVER.role] });
    getStaff.mockResolvedValue(null);
    expect(await saveDiscordVoiceStaff({ guildId: GUILD, staffRoleIds: [ELSEWHERE] })).toMatchObject({ success: false });
    expect(saveStaff).toHaveBeenCalledTimes(1);
  });
});

describe("a statistics channel", () => {
  const wanted = { guildId: GUILD, channelId: IN_SERVER.otherVoice, kind: "members" as const, before: "Members: ", after: "" };

  test("keeps the space before the number, and the first one switches it on", async () => {
    expect(await addDiscordStatChannel(wanted)).toEqual({ success: true, switchedOn: true });
    expect(createStat.mock.calls[0]?.slice(1)).toEqual([GUILD, { channel_id: IN_SERVER.otherVoice, kind: "members", template: "Members: {value}" }]);
    expect(streamer.saveSettings.mock.calls[0]?.[2]).toEqual({ stats_enabled: true });
  });

  test("names what the bot misses in the channel", async () => {
    streamer.discord.answer(botMay(IN_SERVER.otherVoice, ViewChannel, Connect));
    expect(await addDiscordStatChannel(wanted)).toMatchObject({ success: false, error: expect.stringContaining("give it Manage Channels in that channel") });
    streamer.discord.answer({
      [`GET /channels/${IN_SERVER.otherVoice}/permissions/member/${BOT}`]: () => Response.json({ code: 50001, message: "Missing Access" }, { status: 403 }),
    });
    expect(await addDiscordStatChannel(wanted)).toMatchObject({ success: false, error: expect.stringContaining("View Channel and Connect") });
    streamer.discord.answer({ [`GET /channels/${IN_SERVER.otherVoice}/permissions/member/${BOT}`]: () => new Error("offline") });
    expect(await addDiscordStatChannel(wanted)).toMatchObject({ success: false, error: expect.stringContaining("Discord didn't answer") });
    expect(createStat).not.toHaveBeenCalled();
  });

  test("a channel shows one number", async () => {
    createStat.mockResolvedValue(null);
    expect(await addDiscordStatChannel(wanted)).toEqual(refused("That channel already shows a number. Pick another one."));
    expect(streamer.saveSettings).not.toHaveBeenCalled();
  });

  test("a lobby keeps its own name", async () => {
    listHubs.mockResolvedValue([hub({ lobby_channel_id: IN_SERVER.otherVoice })]);
    expect(await addDiscordStatChannel(wanted)).toMatchObject({ success: false, error: expect.stringContaining("lobby") });
    expect(createStat).not.toHaveBeenCalled();
  });

  test("a changed one keeps its channel, and one that is gone stays gone", async () => {
    const change = { guildId: GUILD, statId: STAT, kind: "live" as const, before: "", after: " on Twitch" };
    expect(await saveDiscordStatChannel(change)).toEqual({ success: true });
    expect(updateStat.mock.calls[0]?.slice(1)).toEqual([GUILD, STAT, { kind: "live", template: "{value} on Twitch" }]);
    expect(streamer.clear.mock.calls[0]?.[1]).toEqual({ guildId: GUILD, feature: "stats", subjectId: STAT });
    expect(await saveDiscordStatChannel({ ...change, channelId: IN_SERVER.voice } as never)).toMatchObject({ success: false });
    updateStat.mockResolvedValue(null);
    expect(await saveDiscordStatChannel(change)).toMatchObject({ success: false, error: expect.stringContaining("deleted") });
  });

  test("the text fits in what the database keeps", async () => {
    expect(await addDiscordStatChannel({ ...wanted, before: "a".repeat(83) })).toEqual({ success: true, switchedOn: true });
    expect(createStat.mock.calls[0]?.[2].template).toHaveLength(90);
    expect(await addDiscordStatChannel({ ...wanted, before: "a".repeat(83), after: "b" })).toMatchObject({ success: false });
  });

  test("deleting stays inside the server", async () => {
    await deleteDiscordStatChannel({ guildId: GUILD, statId: STAT });
    expect(deleteStat.mock.calls[0]?.slice(1)).toEqual([GUILD, STAT]);
  });
});
