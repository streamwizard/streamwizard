import { afterEach, beforeEach, describe, expect, it, mock, setSystemTime, spyOn } from "bun:test";
import { DiscordErrorCode } from "@repo/discord-api";
import type { DiscordStatChannel } from "@repo/supabase/queries/discord/servers/stat-channels";

// The real pass, with a database, a Discord and a Twitch in memory.

const NOW = "2027-03-01T12:00:00.000Z";
const env = { DISCORD_BOT_TOKEN: "bot", DISCORD_GUILD_ID: "900" };
mock.module("@/env", () => ({ env }));
const reported = mock((_error: unknown, _context: string) => {});
mock.module("@repo/sentry", () => ({ reportError: reported }));
mock.module("@repo/supabase", () => ({ supabase: {} }));
let followers: () => Promise<number | undefined> = async () => 12345;
mock.module("@repo/twitch-api", () => ({
  TwitchApi: class {
    followers = { getFollowerCount: () => followers() };
  },
}));

const statQueries = await import("@repo/supabase/queries/discord/servers/stat-channels");
const problemQueries = await import("@repo/supabase/queries/discord/servers/problems");
const liveQueries = await import("@repo/supabase/queries/stream/live-status");
const { updateStats } = await import("./update-stats");

let rows: DiscordStatChannel[] = [];
let problems: string[] = [];
let broadcasterId: string | null = "ann";
let isLive = false;
let members = 80;
/** Per server, the channels in it. */
let channels: Record<string, string[]> = {};
let hidden: string[] = [];
let renames: string[] = [];
let answerInstead: (method: string, path: string) => Response | Error | null = () => null;
const refuse = (status: number, code: number) => Response.json({ message: "Refused", code }, { status });

function discord(url: string, init: RequestInit = {}): Response {
  const path = url.replace("https://discord.com/api/v10", "");
  const method = init.method ?? "GET";
  const answer = answerInstead(method, path);
  if (answer instanceof Error) throw answer;
  if (answer) return answer;
  const [, kind, id = "", rest] = /^\/(guilds|channels)\/(\d+)(.*)$/.exec(path) ?? [];
  if (kind === "guilds" && rest === "/channels") return Response.json((channels[id] ?? []).map((channelId) => ({ id: channelId })));
  if (kind === "guilds") return Response.json({ id, approximate_member_count: members });
  if (hidden.includes(id)) return refuse(403, DiscordErrorCode.MissingAccess);
  if (!Object.values(channels).flat().includes(id)) return refuse(404, DiscordErrorCode.UnknownChannel);
  if (method === "PATCH") renames.push(`${id} ${JSON.parse(String(init.body)).name}`);
  return Response.json({ id });
}

const channel = (id: string, values: Partial<DiscordStatChannel> = {}): DiscordStatChannel => ({
  id,
  guild_id: "1",
  channel_id: "11",
  kind: "followers",
  template: "Followers: {value}",
  last_name: null,
  last_changed_at: null,
  created_at: NOW,
  updated_at: NOW,
  ...values,
});

const realFetch = globalThis.fetch;
beforeEach(() => {
  setSystemTime(new Date(NOW));
  process.env.DISCORD_BOT_TOKEN = "bot";
  globalThis.fetch = (async (url: string, init?: RequestInit) => discord(url, init)) as typeof fetch;
  [rows, problems, renames, hidden] = [[channel("a")], [], [], []];
  [broadcasterId, isLive, members] = ["ann", false, 80];
  channels = { "1": ["11", "12", "13"], "2": ["21"] };
  followers = async () => 12345;
  answerInstead = () => null;
  reported.mockClear();

  spyOn(statQueries, "listStatChannelsToUpdate").mockImplementation(async (_, renamedBefore) =>
    rows
      .filter((row) => !row.last_changed_at || Date.parse(row.last_changed_at) < renamedBefore.getTime())
      .map((row) => ({ channel: { ...row }, broadcasterId })),
  );
  spyOn(statQueries, "claimStatChannelRename").mockImplementation(async (_, { id, last_changed_at }) => {
    const row = rows.find((other) => other.id === id && other.last_changed_at === last_changed_at);
    if (row) row.last_changed_at = new Date().toISOString();
    return row !== undefined;
  });
  spyOn(statQueries, "saveStatChannelName").mockImplementation(async (_, id, name) => {
    Object.assign(rows.find((row) => row.id === id) ?? {}, { last_name: name });
  });
  spyOn(liveQueries, "isBroadcasterLive").mockImplementation(async () => isLive);
  spyOn(problemQueries, "listProblems").mockImplementation(
    async (_, guildId) =>
      problems.map((open) => open.split(" ")).filter(([guild]) => guild === guildId).map(([, subject_id, code]) => ({ feature: "stats", subject_id, code })) as never,
  );
  spyOn(problemQueries, "reportProblem").mockImplementation(async (_, { guildId, subjectId, code }) => {
    problems = [...new Set([...problems, `${guildId} ${subjectId} ${code}`])];
  });
  spyOn(problemQueries, "clearProblems").mockImplementation(async (_, { guildId, subjectId, code }) => {
    problems = problems.filter((open) => open !== `${guildId} ${subjectId} ${code}`);
  });
});
afterEach(() => {
  mock.restore();
  setSystemTime();
  globalThis.fetch = realFetch;
  delete process.env.DISCORD_BOT_TOKEN;
});

const pass = () => updateStats(new AbortController().signal);
const minutesLater = (minutes: number) => setSystemTime(new Date(Date.parse(NOW) + minutes * 60_000));

it("shows followers, members and whether the streamer is live", async () => {
  rows = [
    channel("a"),
    channel("b", { channel_id: "12", kind: "members", template: "{value} members" }),
    channel("c", { channel_id: "13", kind: "live", template: "Now: {value}" }),
  ];
  members = 1234567;
  isLive = true;
  await pass();
  expect(renames).toEqual(["11 Followers: 12,345", "12 1,234,567 members", "13 Now: Live"]);
  isLive = false;
  minutesLater(10);
  await pass();
  expect(renames.slice(3)).toEqual(["13 Now: Offline"]);
});

describe("how often it renames", () => {
  it("not when the number is the same", async () => {
    await pass();
    minutesLater(10);
    await pass();
    expect(renames).toHaveLength(1);
  });

  it("not again within a pass of the last time, whatever the number does", async () => {
    await pass();
    followers = async () => 12346;
    minutesLater(5);
    await pass();
    expect(renames).toHaveLength(1);
    minutesLater(10);
    await pass();
    expect(renames[1]).toBe("11 Followers: 12,346");
  });

  it("once when two processes run side by side", async () => {
    await Promise.all([pass(), pass()]);
    expect(renames).toHaveLength(1);
  });

  it("not before the next pass when Discord wants us to wait, and that is no problem", async () => {
    answerInstead = (method) => (method === "PATCH" ? Response.json({ retry_after: 400 }, { status: 429 }) : null);
    await pass();
    expect([problems, rows[0]?.last_name, rows[0]?.last_changed_at]).toEqual([[], null, NOW]);
    answerInstead = () => null;
    minutesLater(10);
    await pass();
    expect(renames).toHaveLength(1);
  });
});

describe("a number that can't be read", () => {
  it("leaves the name as it is when Twitch doesn't answer, and the other channels go on", async () => {
    rows = [channel("a", { last_name: "Followers: 5" }), channel("b", { channel_id: "12", kind: "members", template: "{value} members" })];
    for (const answer of [() => Promise.reject(new Error("Twitch is down")), async () => undefined]) {
      followers = answer;
      await pass();
    }
    expect(renames).toEqual(["12 80 members"]);
    expect([problems, rows[0]?.last_name]).toEqual([[], "Followers: 5"]);
    expect(reported.mock.calls[0]?.[1]).toBe("discord-servers.stats");
  });

  it("asks for a new Twitch login, until there is one", async () => {
    followers = () => Promise.reject(Object.assign(new Error("401"), { response: { status: 401 } }));
    await pass();
    expect(problems).toEqual(["1 a twitch_login_expired"]);
    followers = async () => 5;
    await pass();
    expect([problems, renames]).toEqual([[], ["11 Followers: 5"]]);
  });

  it("says that Twitch isn't connected in place of the expired login", async () => {
    problems = ["1 a twitch_login_expired"];
    broadcasterId = null;
    await pass();
    expect(problems).toEqual(["1 a twitch_not_connected"]);
  });

  it("says that Twitch isn't connected, which members don't need", async () => {
    broadcasterId = null;
    rows = [channel("a"), channel("b", { channel_id: "12", kind: "members", template: "{value} members" })];
    await pass();
    expect([problems, renames]).toEqual([["1 a twitch_not_connected"], ["12 80 members"]]);
  });
});

describe("a channel that can't be renamed", () => {
  it("is a problem without the permission, and it is over once a rename works, also to the same name", async () => {
    await pass();
    followers = async () => 12346;
    minutesLater(10);
    answerInstead = (method) => (method === "PATCH" ? refuse(403, DiscordErrorCode.MissingPermissions) : null);
    await pass();
    expect(problems).toEqual(["1 a missing_permission"]);

    followers = async () => 12345;
    minutesLater(20);
    await pass();
    expect(problems).toEqual(["1 a missing_permission"]);
    answerInstead = () => null;
    minutesLater(30);
    await pass();
    expect([problems, renames.at(-1)]).toEqual([[], "11 Followers: 12,345"]);
  });

  it("is hidden from the bot, or was deleted: it says the one that is true now", async () => {
    channels = { "1": [] };
    hidden = ["11"];
    await pass();
    expect(problems).toEqual(["1 a missing_permission"]);
    hidden = [];
    await pass();
    expect(problems).toEqual(["1 a channel_gone"]);
  });

  it("isn't touched when it is in another server", async () => {
    rows = [channel("a", { channel_id: "21" })];
    await pass();
    expect([renames, problems]).toEqual([[], ["1 a channel_gone"]]);
  });

  it("has a name that Discord doesn't take", async () => {
    answerInstead = (method) => (method === "PATCH" ? refuse(400, 50035) : null);
    await pass();
    expect(problems).toEqual(["1 a name_refused"]);
  });
});

it("one server that fails doesn't hold up another", async () => {
  rows = [channel("a"), channel("b", { guild_id: "2", channel_id: "21" })];
  answerInstead = (_, path) => (path.startsWith("/guilds/1/") ? new Error("no network") : null);
  await pass();
  expect([renames, problems]).toEqual([["21 Followers: 12,345"], []]);
});

it("never touches StreamWizard's own server", async () => {
  rows = [channel("a", { guild_id: "900" })];
  answerInstead = () => new Error("asked about the own server");
  await pass();
  expect([renames, rows[0]?.last_changed_at, reported.mock.calls]).toEqual([[], null, []]);
});
