import { afterAll, beforeEach, expect, setSystemTime, spyOn, test } from "bun:test";
import * as sentry from "@repo/sentry";
import * as analytics from "@repo/supabase/queries/discord/servers/analytics";
import * as history from "@repo/supabase/queries/discord/servers/analytics-history";
import * as invites from "@repo/supabase/queries/discord/servers/invites";
import * as auth from "@/lib/auth";
import * as access from "@/server/discord/servers/access";
import { NOT_YOURS } from "@/server/discord/servers/action";
import * as lists from "@/server/workflows/discord-lists";

const GENERAL = "500000000000000031";
const LOUNGE = "500000000000000032";
const GONE = "500000000000000033";
const INVITER = "500000000000000099";
const ZONE = "Europe/Amsterdam";
/** 31 December in Amsterdam already, and still the 30th in UTC. */
const NOW = new Date("2026-12-30T23:30:00Z");

const signedIn = spyOn(auth, "tryAuthContext");
const check = spyOn(access, "checkDiscordServer");
const look = spyOn(lists, "lookAtServer");
const report = spyOn(sentry, "reportError");
const listDays = spyOn(analytics, "listAnalyticsDays");
const firstDay = spyOn(analytics, "getFirstAnalyticsDay");
const listChannels = spyOn(analytics, "listTopChannels");
const getHistory = spyOn(history, "getDiscordHistory");
const listLinks = spyOn(invites, "listInviteLinks");
const getStats = spyOn(invites, "getInviteStats");
const unused = [spyOn(analytics, "getAnalyticsWeek"), spyOn(analytics, "listAnalyticsStreams"), spyOn(analytics, "listTopEmoji")];
const reads = [listDays, firstDay, listChannels, getHistory, listLinks, getStats, ...unused];
const spies = [signedIn, check, look, report, ...reads];
afterAll(() => {
  for (const spy of spies) spy.mockRestore();
  setSystemTime();
});

const { downloadDiscordAnalytics } = await import("./analytics");
type Input = Parameters<typeof downloadDiscordAnalytics>[0];

let server = 0;
let guildId = "";
const settings = { analytics_enabled: true, analytics_time_zone: ZONE, invites_enabled: true, join_role_enabled: false, join_role_id: null };
const isActive = (changes: Partial<typeof settings> = {}) =>
  check.mockResolvedValue({ status: "active", server: { guild_id: guildId, user_id: "user-1" }, settings: { guild_id: guildId, ...settings, ...changes } } as never);

const day = (date: string, changes: object = {}) => ({ day: date, messages: 10, voice_seconds: 5400, joins: 2, leaves: 1, counted_seconds: 86_400, read_seconds: 0, active_members: null, members: 30, ...changes });
const channel = (channel_id: string, messages: number, voice_seconds = 0) => ({ channel_id, messages, voice_seconds, reactions: 0, messages_before: 0, voice_seconds_before: 0 });
const download = (changes: Partial<Input> = {}) => downloadDiscordAnalytics({ guildId, view: "7d", kind: "days", separator: ",", ...changes });
async function linesOf(changes: Partial<Input> = {}): Promise<string[]> {
  const answer = await download(changes);
  if (!answer.success) throw new Error(answer.error);
  return answer.csv.split("\r\n").slice(0, -1);
}

beforeEach(() => {
  setSystemTime(NOW);
  for (const spy of spies) spy.mockReset();
  // The whole days are remembered for a minute per server.
  guildId = `6000000000000000${10 + server++}`;
  signedIn.mockResolvedValue({ user: { id: "user-1" } } as never);
  isActive();
  report.mockReturnValue(undefined);
  for (const spy of unused) spy.mockResolvedValue([]);
  getHistory.mockResolvedValue(null);
  firstDay.mockResolvedValue("2026-12-26");
  const all = [
    day("2026-12-26", { counted_seconds: 0, read_seconds: 86_400, voice_seconds: 0, joins: 0, leaves: 0 }),
    day("2026-12-27", { counted_seconds: 40_000, read_seconds: 46_400 }),
    day("2026-12-28", { messages: 0, voice_seconds: 0, joins: 0, leaves: 0 }),
    day("2026-12-30", { counted_seconds: 3600 }),
    day("2026-12-31", { messages: 3, voice_seconds: 60, counted_seconds: 1800 }),
  ];
  listDays.mockImplementation(async (_client, _guild, { from, to }) => all.filter((row) => row.day >= from && row.day <= to) as never);
  listChannels.mockImplementation(async (_client, _guild, { from, to }) => (from === to ? [channel(LOUNGE, 50)] : [channel(GENERAL, 20, 600), channel(LOUNGE, 1, 3600), channel(GONE, 5)]) as never);
  const channels = [
    { id: GENERAL, name: 'general, "chat"', type: 0, position: 0, parent_id: null },
    { id: LOUNGE, name: "🎮=lounge", type: 2, position: 1, parent_id: null },
  ];
  look.mockResolvedValue({ status: "ready", lists: { channels, roles: [{ id: guildId, permissions: "1024" }] } } as never);
  const link = (code: string, changes: object = {}) => ({ code, source: "discord", name: null, channel_id: null, inviter_discord_user_id: INVITER, gone_at: null, ...changes });
  listLinks.mockResolvedValue([link("tik", { name: "=TikTok, bio" }), link("secret1"), link("ours", { source: "vanity" })] as never);
  const stat = (code: string | null, source: string | null, joined: number) => ({ code, source, joined, still_here: 0, in_crowds: 0 });
  getStats.mockResolvedValue([stat("tik", "discord", 9), stat("secret1", "discord", 5), stat("ours", "vanity", 4), stat("secret2", null, 3), stat(null, "voice", 2), stat(null, null, 1)] as never);
});

test("per day: every day of the period, and what nobody counted is empty", async () => {
  expect(await linesOf()).toEqual([
    '"Date","Messages","Joined","Left","Time in voice (minutes)","Counted"',
    '"2026-12-24",,,,,"Not counted"',
    '"2026-12-25",,,,,"Not counted"',
    '"2026-12-26",10,,,,"Messages only"',
    '"2026-12-27",10,2,1,90,"Part of the day"',
    '"2026-12-28",0,0,0,0,"Whole day"',
    '"2026-12-29",,,,,"Not counted"',
    '"2026-12-30",10,2,1,90,"Part of the day"',
    '"2026-12-31",3,2,1,1,"Today so far"',
  ]);
});

test("the days and the zone of the server are in the file name", async () => {
  expect(await download()).toMatchObject({ name: "discord-per-day-2026-12-24-to-2026-12-31-Europe-Amsterdam.csv" });
  expect(await download({ view: "today", kind: "invites" })).toMatchObject({ name: "discord-per-invite-link-2026-12-31-Europe-Amsterdam.csv" });
  isActive({ analytics_time_zone: "America/Argentina/Buenos_Aires" });
  expect(await download({ view: "today" })).toMatchObject({ name: "discord-per-day-2026-12-30-America-Argentina-Buenos_Aires.csv" });
});

test("today alone is one line, which is empty before anything was saved", async () => {
  expect((await linesOf({ view: "today" })).slice(1)).toEqual(['"2026-12-31",3,2,1,1,"Today so far"']);
  listDays.mockResolvedValue([]);
  expect((await linesOf({ view: "today" })).slice(1)).toEqual(['"2026-12-31",,,,,"Not counted"']);
});

test("per channel: with today in it, by name and without an id", async () => {
  const lines = await linesOf({ kind: "channels", separator: ";" });
  expect(lines).toEqual([
    '"Channel";"Messages";"Time in voice (minutes)"',
    '"#🎮=lounge";51;60',
    '"#general, ""chat""";20;10',
    '"A hidden or deleted channel";5;0',
  ]);
});

test("no file per channel when Discord doesn't say what they are called", async () => {
  look.mockResolvedValue({ status: "not_answering" });
  expect((await download({ kind: "channels" })).success).toBe(false);
  expect((await download({ kind: "days" })).success).toBe(true);
});

test("per invite link: nothing that leads to a member", async () => {
  const lines = await linesOf({ kind: "invites" });
  expect(lines).toEqual([
    '"Invite link","Joined"',
    '"\'=TikTok, bio",9',
    '"Link without a name 1",5',
    '"discord.gg/ours",4',
    '"Link without a name 2",3',
    '"Voice channel invites",2',
    '"We don\'t know which link",1',
  ]);
  for (const secret of [INVITER, "secret1", "secret2"]) expect(lines.join()).not.toContain(secret);
  // From midnight on the clock of the server.
  expect(getStats.mock.calls[0]![2]).toEqual(new Date("2026-12-23T23:00:00Z"));
});

test("reads nothing for who may not see the page's numbers", async () => {
  const refused = async (changes?: Partial<Input>) => {
    const answer = await download(changes);
    expect(reads.flatMap((spy) => spy.mock.calls as unknown[])).toEqual([]);
    return answer.success ? null : answer.error;
  };
  expect(await refused({ kind: "members" as "days" })).not.toBeNull();
  expect(await refused({ view: "all" as "7d" })).not.toBeNull();
  expect(await refused({ separator: "=" as "," })).not.toBeNull();
  isActive({ analytics_enabled: false });
  expect(await refused()).toContain("Counting is off");
  isActive({ invites_enabled: false });
  expect(await refused({ kind: "invites" })).toContain("The invite tracker is off");
  check.mockResolvedValue({ status: "stopped", why: "no_plan" } as never);
  expect(await refused()).not.toBeNull();
  check.mockResolvedValue({ status: "not_found" } as never);
  expect(await refused()).toBe(NOT_YOURS);
  signedIn.mockResolvedValue(null);
  expect(await refused()).not.toBeNull();
});
