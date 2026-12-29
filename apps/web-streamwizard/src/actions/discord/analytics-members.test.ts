import { afterAll, beforeEach, describe, expect, mock, spyOn, test } from "bun:test";
import * as discordApi from "@repo/discord-api";
import { DiscordPermission } from "@repo/discord-api/permissions";
import * as memberNumbers from "@repo/supabase/queries/discord/servers/member-numbers";
import { discordBot } from "@/server/discord/servers/bot";
import { botMay, ELSEWHERE, GUILD, IN_SERVER, streamerWithServer } from "../../../test/discord-server-action";

const streamer = streamerWithServer();
const realCache = { ...(await import("next/cache")) };
mock.module("next/cache", () => ({ ...realCache, revalidatePath: streamer.revalidate }));
const top = spyOn(memberNumbers, "listTopMembers");
const groups = spyOn(memberNumbers, "getMemberGroups");
const names = spyOn(discordBot, "readMemberNames");
afterAll(() => {
  streamer.restore();
  for (const spy of [top, groups, names]) spy.mockRestore();
  mock.module("next/cache", () => realCache);
});

const { readDiscordMembers, setDiscordLeaderboard, startDiscordMembers, stopDiscordMembers } = await import("./analytics-members");

const COUNTING = { analytics_enabled: true, analytics_time_zone: "UTC" };
const PER_MEMBER = { ...COUNTING, analytics_members_enabled: true };
const patches = () => streamer.saveSettings.mock.calls.map(([, , patch]) => patch);
const posts = () => streamer.discord.calls.filter(({ method }) => method === "POST");
const start = (channelId = IN_SERVER.text) => startDiscordMembers({ guildId: GUILD, channelId });

beforeEach(() => {
  streamer.reset(COUNTING);
  for (const spy of [top, groups, names]) spy.mockReset();
  groups.mockResolvedValue([{ active_days: 1, members: 2 }]);
  streamer.discord.answer({ ...botMay(IN_SERVER.text, DiscordPermission.ViewChannel, DiscordPermission.SendMessages), [`POST /channels/${IN_SERVER.text}/messages`]: () => Response.json({ id: "1" }) });
});

describe("starting to count per member", () => {
  test("tells the members first", async () => {
    streamer.saveSettings.mockImplementation(async (_, guild_id, patch) => {
      expect(posts()).toHaveLength(1);
      return { guild_id, ...COUNTING, ...patch } as never;
    });
    expect(await start()).toEqual({ success: true });
    expect(patches()).toEqual([{ analytics_members_enabled: true }]);
    expect(JSON.stringify(posts()[0])).toContain("/privacy delete");
    expect(streamer.refresh.mock.calls[0]).toEqual([GUILD, { switchedOn: ["analytics_members"] }]);
  });

  test("doesn't start when the message can't be posted, or the channel isn't theirs", async () => {
    expect((await start(ELSEWHERE)).success).toBe(false);
    streamer.discord.answer(botMay(IN_SERVER.text, DiscordPermission.ViewChannel));
    expect((await start()).success).toBe(false);
    expect([posts().length, patches().length]).toEqual([0, 0]);
  });

  test("needs the counting of the server, and doesn't post twice", async () => {
    streamer.reset({ analytics_enabled: false });
    expect((await start()).success).toBe(false);
    streamer.reset(PER_MEMBER);
    expect(await start()).toEqual({ success: true });
    expect([posts().length, patches().length]).toEqual([0, 0]);
  });
});

test("stopping also closes the list", async () => {
  streamer.reset(PER_MEMBER);
  expect(await stopDiscordMembers({ guildId: GUILD })).toEqual({ success: true });
  expect(patches()).toEqual([{ analytics_members_enabled: false, analytics_leaderboard_enabled: false }]);
});

test("the list for everybody needs the counting per member", async () => {
  expect((await setDiscordLeaderboard({ guildId: GUILD, enabled: true })).success).toBe(false);
  streamer.reset(PER_MEMBER);
  expect(await setDiscordLeaderboard({ guildId: GUILD, enabled: true })).toEqual({ success: true });
  expect(patches()).toEqual([{ analytics_leaderboard_enabled: true }]);
});

describe("the list", () => {
  const member = (user_id: string) => ({ user_id, messages: 1, reactions: 0, voice_seconds: 0, active_days: 1 });
  const read = () => readDiscordMembers({ guildId: GUILD, view: "today" });

  beforeEach(() => {
    streamer.reset(PER_MEMBER);
    top.mockResolvedValue([member("11"), member("12")]);
  });

  test("leaves out who isn't in the server any more", async () => {
    names.mockResolvedValue({ ok: true, data: { members: [{ id: "12", name: "Mia", avatarUrl: "https://cdn.discordapp.com/a.webp" }] } });
    expect(await read()).toMatchObject({ success: true, loaded: { members: [{ user_id: "12", name: "Mia" }], groups: [{ members: 2 }] } });
    const today = new Date().toISOString().slice(0, 10);
    expect(top.mock.calls[0]!.slice(1, 3)).toEqual([GUILD, { from: today, to: today }]);
  });

  test("has no names while the bot is away, and isn't there when it is off", async () => {
    names.mockResolvedValue({ ok: false } as never);
    expect(await read()).toMatchObject({ success: true, loaded: { members: [{ name: null }, { name: null }] } });
    streamer.reset(COUNTING);
    expect((await read()).success).toBe(false);
  });
});
