import { afterAll, beforeEach, describe, expect, mock, spyOn, test } from "bun:test";
import * as sentry from "@repo/sentry";
import * as analytics from "@repo/supabase/queries/discord/servers/analytics";
import * as auth from "@/lib/auth";
import * as access from "@/server/discord/servers/access";
import { NOT_YOURS } from "@/server/discord/servers/action";
import * as settings from "@/server/discord/servers/save-settings";
import * as lists from "@/server/workflows/discord-lists";

const GUILD = "500000000000000021";
const GENERAL = "500000000000000031";
const PRIVATE = "500000000000000032";
const JOIN_ROLE = "500000000000000041";
const VIEW = "1024";

const realCache = { ...(await import("next/cache")) };
mock.module("next/cache", () => ({ ...realCache, revalidatePath: () => {} }));
const signedIn = spyOn(auth, "tryAuthContext");
const check = spyOn(access, "checkDiscordServer");
const look = spyOn(lists, "lookAtServer");
const saveChannels = spyOn(analytics, "saveCountedChannels");
const listDays = spyOn(analytics, "listAnalyticsDays");
const getWeek = spyOn(analytics, "getAnalyticsWeek");
const listChannels = spyOn(analytics, "listTopChannels");
const listDaysOfChannel = spyOn(analytics, "listChannelDays");
const saveSettings = spyOn(settings, "saveDiscordSettings");
const report = spyOn(sentry, "reportError");
const spies = [listDaysOfChannel, listDays, getWeek, listChannels, signedIn, check, look, saveChannels, saveSettings, report];
afterAll(() => {
  for (const spy of spies) spy.mockRestore();
  mock.module("next/cache", () => realCache);
});

const { readDiscordChannelDays, readDiscordToday, saveDiscordAnalytics, startDiscordAnalytics, stopDiscordAnalytics } = await import("./analytics");
const { loadCountableChannels } = await import("@/server/discord/analytics/channels");

const server = { guild_id: GUILD, user_id: "user-1" };
const noRole = { join_role_enabled: false, join_role_id: null };
const patches = () => saveSettings.mock.calls.map(([, patch]) => patch);

beforeEach(() => {
  for (const spy of spies) spy.mockReset();
  signedIn.mockResolvedValue({ user: { id: "user-1" } } as never);
  check.mockResolvedValue({ status: "active", server, settings: { guild_id: GUILD, ...noRole } } as never);
  const channels = [
    { id: GENERAL, name: "general", type: 0, position: 0, parent_id: null },
    {
      id: PRIVATE,
      name: "members",
      type: 15,
      position: 1,
      parent_id: null,
      permission_overwrites: [
        { id: GUILD, type: 0, allow: "0", deny: VIEW },
        { id: JOIN_ROLE, type: 0, allow: VIEW, deny: "0" },
      ],
    },
    { id: "500000000000000033", name: "Rooms", type: 4, position: 2, parent_id: null },
  ];
  const roles = [
    { id: GUILD, permissions: VIEW },
    { id: JOIN_ROLE, permissions: "0" },
  ];
  look.mockResolvedValue({ status: "ready", lists: { channels, roles } } as never);
  saveChannels.mockResolvedValue(undefined);
  saveSettings.mockResolvedValue({} as never);
  report.mockReturnValue(undefined);
});

describe("starting and stopping", () => {
  test("starts on the clock of the streamer, and stops", async () => {
    expect(await startDiscordAnalytics({ guildId: GUILD, timeZone: "Europe/Amsterdam" })).toEqual({ success: true });
    expect(await stopDiscordAnalytics({ guildId: GUILD })).toEqual({ success: true });
    expect(patches()).toEqual([{ analytics_enabled: true, analytics_time_zone: "Europe/Amsterdam" }, { analytics_enabled: false }]);
  });

  test("does nothing in somebody else's server or with a time zone that isn't one", async () => {
    expect(await startDiscordAnalytics({ guildId: GUILD, timeZone: "Mars/Base" })).toEqual({ success: false, error: "Pick a time zone." });
    check.mockResolvedValue({ status: "not_found" } as never);
    expect(await startDiscordAnalytics({ guildId: GUILD, timeZone: "UTC" })).toEqual({ success: false, error: NOT_YOURS });
    expect(await stopDiscordAnalytics({ guildId: GUILD })).toEqual({ success: false, error: NOT_YOURS });
    expect(saveSettings).not.toHaveBeenCalled();
  });
});

describe("what counts", () => {
  test("saves the channels first, and then tells the bot", async () => {
    const order: string[] = [];
    saveChannels.mockImplementation(async () => void order.push("channels"));
    saveSettings.mockImplementation(async () => (order.push("settings"), {}) as never);
    expect(await saveDiscordAnalytics({ guildId: GUILD, timeZone: "UTC", channels: { [PRIVATE]: true, [GENERAL]: false } })).toEqual({ success: true });
    expect(order).toEqual(["channels", "settings"]);
    expect(saveChannels.mock.calls[0]!.slice(1)).toEqual([GUILD, new Map([[PRIVATE, true], [GENERAL, false]])]);
  });

  test("saves nothing for a channel of another server, or when Discord doesn't answer", async () => {
    const save = (channel: string) => saveDiscordAnalytics({ guildId: GUILD, timeZone: "UTC", channels: { [channel]: true } });
    expect((await save("500000000000000099")).success).toBe(false);
    look.mockResolvedValue({ status: "not_answering" });
    expect((await save(GENERAL)).success).toBe(false);
    expect([saveChannels.mock.calls.length, saveSettings.mock.calls.length]).toEqual([0, 0]);
  });
});

describe("today, for a page that is open", () => {
  beforeEach(() => {
    listDays.mockResolvedValue([{ messages: 7, voice_seconds: 60, joins: 1, members: 30 }] as never);
    getWeek.mockResolvedValue([{ weekday: 1, hour: 9, messages: 7, voice_seconds: 60, counted_seconds: 60, read_seconds: 0 }]);
    listChannels.mockResolvedValue([]);
  });

  test("gives the totals of one day, in the time zone of the server", async () => {
    const zone = "Pacific/Kiritimati";
    check.mockResolvedValue({ status: "active", server, settings: { guild_id: GUILD, analytics_time_zone: zone } } as never);
    const day = new Intl.DateTimeFormat("en-CA", { timeZone: zone }).format(new Date());
    expect(await readDiscordToday({ guildId: GUILD })).toMatchObject({ success: true, today: { day, now: { messages: 7, voice_seconds: 60, joins: 1 }, members: 30, channels: [] } });
    expect(listDays.mock.calls[0]!.slice(1)).toEqual([GUILD, { from: day, to: day }]);
  });

  test("not for somebody else's server", async () => {
    check.mockResolvedValue({ status: "not_found" } as never);
    expect(await readDiscordToday({ guildId: GUILD })).toEqual({ success: false, error: NOT_YOURS });
    expect(listDays).not.toHaveBeenCalled();
  });
});

test("a channel is private unless everybody sees it, also through the role they get when they join", async () => {
  const privates = async (everybody: Parameters<typeof loadCountableChannels>[1]) => {
    const answer = await loadCountableChannels(server, everybody);
    return answer.status === "ready" ? answer.channels.map(({ id, isPrivate }) => [id, isPrivate]) : answer;
  };
  expect(await privates(noRole)).toEqual([[GENERAL, false], [PRIVATE, true]]);
  expect(await privates({ join_role_enabled: true, join_role_id: JOIN_ROLE })).toEqual([[GENERAL, false], [PRIVATE, false]]);
  expect(await privates({ join_role_enabled: false, join_role_id: JOIN_ROLE })).toEqual([[GENERAL, false], [PRIVATE, true]]);
});

test("one channel has every day of the range, also the quiet ones", async () => {
  check.mockResolvedValue({ status: "active", server, settings: { guild_id: GUILD, analytics_time_zone: "UTC" } } as never);
  const yesterday = new Date(Date.now() - 86_400_000).toISOString().slice(0, 10);
  listDaysOfChannel.mockResolvedValue([{ day: yesterday, messages: 5, voice_seconds: 0, reactions: 0 }]);
  const answer = await readDiscordChannelDays({ guildId: GUILD, channelId: GENERAL, range: "7d" });
  // The whole days, and today.
  expect(answer.success && [answer.points.length, answer.points.at(-2), answer.points.at(-1)?.messages]).toEqual([8, { day: yesterday, messages: 5, voice_seconds: 0 }, 0]);
  expect((await readDiscordChannelDays({ guildId: GUILD, channelId: GENERAL, range: "all" as "7d" })).success).toBe(false);
});
