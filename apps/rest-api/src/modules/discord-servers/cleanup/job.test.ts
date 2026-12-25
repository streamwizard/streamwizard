import { afterEach, beforeEach, describe, expect, it, mock, setSystemTime, spyOn } from "bun:test";
import { DiscordErrorCode } from "@repo/discord-api";

// The life of a server after its plan ended, day by day: the real clean-up
// with a database, a Discord and a storage in memory.

const START = Date.parse("2027-03-01T04:00:00.000Z");
const env = { DISCORD_BOT_TOKEN: "bot", DISCORD_GUILD_ID: "900" };
mock.module("@/env", () => ({ env }));
const reported = mock((_error: unknown, _context: string) => {});
mock.module("@repo/sentry", () => ({ reportError: reported }));
mock.module("@repo/supabase", () => ({ supabase: {} }));
let deleteFiles: (prefix: string) => Promise<number>;
const withStorage = (r2: { deletePrefix: (prefix: string) => Promise<number> } | null) => mock.module("@/lib/r2", () => ({ r2 }));
withStorage(null);

const cleanUpQueries = await import("@repo/supabase/queries/discord/servers/cleanup");
const serverQueries = await import("@repo/supabase/queries/discord/servers/servers");
const grantQueries = await import("@repo/supabase/queries/discord/servers/role-grants");
const alertQueries = await import("@repo/supabase/queries/discord/servers/alerts");
const ownedQueries = await import("@repo/supabase/queries/accounts/discord-servers");
const markQueries = await import("@repo/supabase/queries/discord/servers/role-marks");
const sweepQueries = await import("@repo/supabase/queries/tickets/sweep");
const ticketQueries = await import("@repo/supabase/queries/tickets/tickets");
const archiveQueries = await import("@repo/supabase/queries/tickets/archive");
const { cleanUpServers } = await import("./job");

interface Server {
  guild_id: string;
  user_id: string;
  /** What active_discord_servers() says. */
  isActive: boolean;
  ended_at: string | null;
  removed_at: string | null;
  /** Members with a role from the bot. */
  roles: string[];
  livePosts: number;
  openTickets: string[];
}
let servers: Server[] = [];
let botIsIn: Set<string>;
let files: Set<string>;
/** What happened outside the database's own bookkeeping, with the day. */
let diary: string[] = [];
let answerInstead: (method: string, path: string) => Response | Error | null = () => null;

const day = () => Math.round((Date.now() - START) / 86_400_000);
const note = (what: string) => void diary.push(`day ${day()}: ${what}`);
const find = (guildId: string) => servers.find((server) => server.guild_id === guildId);
/** The database writes a moment after the pass began. */
const stamp = () => new Date(Date.now() + 1000).toISOString();
const refuse = (status: number, code: number) => Response.json({ message: "Refused", code }, { status });

function discord(url: string, init: RequestInit = {}): Response {
  const path = url.replace("https://discord.com/api/v10", "");
  const method = init.method ?? "GET";
  const answer = answerInstead(method, path);
  if (answer instanceof Error) throw answer;
  if (answer) return answer;
  const guildId = /guilds\/(\d+)/.exec(path)?.[1] ?? "";
  if (!botIsIn.has(guildId)) return method === "GET" ? refuse(403, DiscordErrorCode.MissingAccess) : refuse(404, DiscordErrorCode.UnknownGuild);
  if (method === "GET") return Response.json({ id: guildId });
  const member = /members\/(\d+)/.exec(path)?.[1];
  if (member) {
    note(`role off ${member}`);
    const server = find(guildId);
    if (server) server.roles = server.roles.filter((id) => id !== member);
  } else {
    note(`bot leaves ${guildId}`);
    botIsIn.delete(guildId);
  }
  return new Response(null, { status: 204 });
}

const server = (guildId: string, values: Partial<Server> = {}): Server => ({
  guild_id: guildId,
  user_id: `owner of ${guildId}`,
  isActive: false,
  ended_at: null,
  removed_at: null,
  roles: [],
  livePosts: 0,
  openTickets: [],
  ...values,
});

const realFetch = globalThis.fetch;
beforeEach(() => {
  setSystemTime(new Date(START));
  process.env.DISCORD_BOT_TOKEN = "bot";
  globalThis.fetch = (async (url: string, init?: RequestInit) => discord(url, init)) as typeof fetch;
  servers = [server("1")];
  botIsIn = new Set(["1", "2", "900"]);
  files = new Set(["discord-tickets/1/t1/a.png", "discord-tickets/12/t9/b.png"]);
  diary = [];
  answerInstead = () => null;
  reported.mockClear();
  deleteFiles = async (prefix) => {
    const found = [...files].filter((file) => file.startsWith(prefix));
    for (const file of found) files.delete(file);
    note(`files deleted ${prefix}`);
    return found.length;
  };
  withStorage({ deletePrefix: (prefix) => deleteFiles(prefix) });
  spyOn(markQueries, "markRoleChanges").mockResolvedValue(undefined);

  spyOn(cleanUpQueries, "syncEndedServers").mockImplementation(async () => {
    const open = servers.filter((row) => !row.removed_at);
    const ended = open.filter((row) => !row.isActive && !row.ended_at);
    const returned = open.filter((row) => row.isActive && row.ended_at);
    for (const row of ended) row.ended_at = stamp();
    for (const row of returned) row.ended_at = null;
    return { ended: ended.map((row) => row.guild_id), returned: returned.map((row) => row.guild_id) };
  });
  spyOn(cleanUpQueries, "listServersToLeave").mockImplementation(
    async (_, before) => servers.filter((row) => !row.removed_at && !row.isActive && row.ended_at && Date.parse(row.ended_at) < before.getTime()) as never,
  );
  spyOn(cleanUpQueries, "listServersToDelete").mockImplementation(
    async (_, before) => servers.filter((row) => row.removed_at && Date.parse(row.removed_at) < before.getTime()) as never,
  );
  spyOn(cleanUpQueries, "deleteServerData").mockImplementation(async (_, guildId, options) => {
    if (options?.onlyIfGone && !find(guildId)?.removed_at) return false;
    servers = servers.filter((row) => row.guild_id !== guildId);
    note(`data deleted ${guildId}`);
    return true;
  });
  spyOn(serverQueries, "getServerState").mockImplementation(async (_, guildId) => {
    const row = find(guildId);
    return (row && !row.removed_at ? { state: row.isActive ? "active" : "ended", server: { ...row } } : null) as never;
  });
  spyOn(serverQueries, "getServer").mockImplementation(async (_, guildId) => (find(guildId) ?? null) as never);
  spyOn(serverQueries, "markServerRemoved").mockImplementation(async (_, guildId) => {
    Object.assign(find(guildId) ?? {}, { removed_at: stamp() });
    return true;
  });
  spyOn(grantQueries, "endRoleGrants").mockImplementation(async (_, { guildId = "" }) => {
    const count = find(guildId)?.roles.length ?? 0;
    if (count) note(`${count} roles to take back`);
    return count;
  });
  spyOn(ownedQueries, "listOwnedDiscordServers").mockImplementation(async (_, userId) =>
    servers
      .filter((row) => row.user_id === userId)
      .map((row) => ({
        guildId: row.guild_id,
        botIsIn: !row.removed_at,
        givenRoles: row.roles.map((discordUserId) => ({ discordUserId, roleId: `5${discordUserId}` })),
      })),
  );
  spyOn(alertQueries, "endAlertPostsOfServer").mockImplementation(async (_, guildId) => {
    const row = find(guildId);
    const count = row?.livePosts ?? 0;
    if (row) row.livePosts = 0;
    if (count) note(`${count} live posts end`);
    return count;
  });
  spyOn(sweepQueries, "listOpenTicketsForSweep").mockImplementation(
    async (_, guildId) => (find(guildId)?.openTickets ?? []).map((channel_id) => ({ channel_id })) as never,
  );
  spyOn(ticketQueries, "closeTicket").mockImplementation(async (_, channelId, { code }) => {
    for (const row of servers) row.openTickets = row.openTickets.filter((id) => id !== channelId);
    note(`ticket ${channelId} closed (${code})`);
    return { id: channelId } as never;
  });
  spyOn(archiveQueries, "stampTicketTranscript").mockImplementation(async () => 0);
});
afterEach(() => {
  mock.restore();
  setSystemTime();
  globalThis.fetch = realFetch;
  delete process.env.DISCORD_BOT_TOKEN;
});

const pass = () => cleanUpServers(new AbortController().signal);
/** The pass is at the same time every day. */
const goToDay = (number: number) => setSystemTime(new Date(START + number * 86_400_000));
/** One pass a day. `atNight` is what the other jobs did since the pass. */
async function liveThrough(from: number, to: number, atNight: () => void = () => {}) {
  for (let number = from; number <= to; number++) {
    goToDay(number);
    await pass().catch(() => {});
    atNight();
  }
}
const allRolesOff = () => {
  for (const row of servers) row.roles = [];
};

describe("a server whose plan ended on day 0", () => {
  it("without anything running: the bot leaves after 14 full days, and the data goes 30 full days after that", async () => {
    await liveThrough(0, 60);
    expect(diary).toEqual([
      "day 15: bot leaves 1",
      "day 46: files deleted discord-tickets/1/",
      "day 46: data deleted 1",
    ]);
    expect([...files]).toEqual(["discord-tickets/12/t9/b.png"]);
  });

  it("with roles, a live post and a ticket: they end first, and the bot leaves once the other jobs did that", async () => {
    servers = [server("1", { roles: ["21", "22"], livePosts: 1, openTickets: ["t1"] })];
    await liveThrough(0, 60, () => {
      if (day() >= 15) allRolesOff();
    });
    expect(diary).toEqual([
      "day 15: 2 roles to take back",
      "day 15: 1 live posts end",
      "day 15: ticket t1 closed (force)",
      "day 16: bot leaves 1",
      "day 47: files deleted discord-tickets/1/",
      "day 47: data deleted 1",
    ]);
  });

  it("with roles that nobody takes off: the bot tries that itself after 16 days, and leaves anyway", async () => {
    servers = [server("1", { roles: ["21", "22"] })];
    answerInstead = (_, path) => (path.includes("/members/21/") ? refuse(403, DiscordErrorCode.MissingPermissions) : null);
    await liveThrough(0, 20);
    expect(diary.filter((line) => !line.includes("to take back"))).toEqual(["day 17: role off 22", "day 17: bot leaves 1"]);
    expect(find("1")?.removed_at).not.toBeNull();
  });

  it("keeps everything when the plan comes back in time, and counts anew after that", async () => {
    await liveThrough(0, 14);
    Object.assign(servers[0]!, { isActive: true });
    await liveThrough(15, 40);
    expect(servers[0]?.ended_at).toBeNull();
    Object.assign(servers[0]!, { isActive: false });
    await liveThrough(41, 55);
    expect(diary).toEqual([]);
    await liveThrough(56, 56);
    expect(diary).toEqual(["day 56: bot leaves 1"]);
  });

  it("keeps the data when the bot is added again within the 30 days", async () => {
    await liveThrough(0, 30);
    botIsIn.add("1");
    Object.assign(servers[0]!, { isActive: true, removed_at: null, ended_at: null });
    await liveThrough(31, 100);
    expect(diary).toEqual(["day 15: bot leaves 1"]);
  });
});

it("does nothing to servers that are fine, however long it runs", async () => {
  servers = [server("1", { isActive: true, roles: ["21"], livePosts: 1, openTickets: ["t1"] })];
  await liveThrough(0, 100);
  expect(diary).toEqual([]);
  expect(servers[0]).toMatchObject({ ended_at: null, removed_at: null });
});

it("never touches StreamWizard's own server, also not when it has a row", async () => {
  const longAgo = new Date(START - 100 * 86_400_000).toISOString();
  for (const values of [{ ended_at: longAgo, roles: ["21"], openTickets: ["t1"] }, { removed_at: longAgo }]) {
    servers = [server("900", values)];
    await liveThrough(0, 40);
  }
  expect(diary).toEqual([]);
  expect(servers).toHaveLength(1);
});

describe("when somebody doesn't answer", () => {
  it("nothing goes while the database can't say which servers are active", async () => {
    const isDown = async () => {
      throw new Error("database is down");
    };
    await liveThrough(0, 0);
    spyOn(cleanUpQueries, "syncEndedServers").mockImplementation(isDown);
    await liveThrough(1, 60);
    expect(diary).toEqual([]);
  });

  it("the bot leaves once Discord answers, and the server isn't marked as left before that", async () => {
    answerInstead = () => new Response("busy", { status: 503 });
    await liveThrough(0, 20);
    expect([diary, find("1")?.removed_at]).toEqual([[], null]);
    answerInstead = () => null;
    await liveThrough(21, 21);
    expect(diary).toEqual(["day 21: bot leaves 1"]);
  });

  it("nothing is deleted while Discord can't say that the bot is out, or says that it is in", async () => {
    await liveThrough(0, 20);
    const answers = [new Error("no network"), refuse(401, 0), Response.json({ retry_after: 60 }, { status: 429 }), refuse(403, 0)];
    for (const [index, answer] of answers.entries()) {
      answerInstead = () => (answer instanceof Error ? answer : answer.clone());
      await liveThrough(50 + index, 50 + index);
    }
    answerInstead = () => null;
    botIsIn.add("1");
    await liveThrough(60, 60);
    expect(diary).toEqual(["day 15: bot leaves 1"]);
    expect(files.size).toBe(2);

    botIsIn.delete("1");
    await liveThrough(61, 61);
    expect(diary.at(-1)).toBe("day 61: data deleted 1");
  });

  it("the data waits for the files: without them nobody knows what to delete", async () => {
    await liveThrough(0, 20);
    const works = deleteFiles;
    deleteFiles = async () => {
      throw new Error("storage is down");
    };
    await liveThrough(50, 50);
    withStorage(null);
    await liveThrough(51, 51);
    expect(servers).toHaveLength(1);
    expect(reported.mock.calls.at(-1)?.[1]).toBe("discord-servers.cleanup-storage");
    withStorage({ deletePrefix: works });
    await liveThrough(52, 52);
    expect([servers, files.size]).toEqual([[], 1]);
  });

  it("one server that fails doesn't hold up another", async () => {
    servers = [server("1"), server("2")];
    answerInstead = (_, path) => (path.includes("/guilds/1") ? new Error("no network") : null);
    await liveThrough(0, 15);
    expect(diary).toEqual(["day 15: bot leaves 2"]);
  });
});

describe("a pass that is cut off", () => {
  it("after the bot left, before that was written down: the next one writes it down", async () => {
    await liveThrough(0, 14);
    const crash = spyOn(serverQueries, "markServerRemoved").mockImplementationOnce(async () => {
      throw new Error("killed");
    });
    await liveThrough(15, 15);
    expect([botIsIn.has("1"), find("1")?.removed_at]).toEqual([false, null]);
    await liveThrough(16, 16);
    expect(find("1")?.removed_at).toStartWith("2027-03-17");
    expect(crash).toHaveBeenCalledTimes(2);
    expect(diary).toEqual(["day 15: bot leaves 1"]);
  });

  it("between the files and the data: the next one deletes the data", async () => {
    await liveThrough(0, 45);
    spyOn(cleanUpQueries, "deleteServerData").mockImplementationOnce(async () => {
      throw new Error("killed");
    });
    await liveThrough(46, 47);
    expect(diary.slice(1)).toEqual([
      "day 46: files deleted discord-tickets/1/",
      "day 47: files deleted discord-tickets/1/",
      "day 47: data deleted 1",
    ]);
  });

  it("by a stop: it starts on nothing more", async () => {
    await liveThrough(0, 14);
    goToDay(15);
    const stopping = new AbortController();
    stopping.abort();
    await cleanUpServers(stopping.signal);
    expect(diary).toEqual([]);
  });
});

describe("looks again right before it takes something", () => {
  it("roles and the bot: the plan can be back since the list was made", async () => {
    servers = [server("1", { roles: ["21"] })];
    await liveThrough(0, 14);
    goToDay(17);
    const stale = { ...servers[0]! };
    spyOn(cleanUpQueries, "listServersToLeave").mockImplementation(async () => {
      Object.assign(servers[0]!, { isActive: true });
      return [stale] as never;
    });
    await pass();
    expect(diary).toEqual([]);
  });

  it("files and data: the bot can be added again since the list was made", async () => {
    await liveThrough(0, 45);
    goToDay(46);
    const stale = { ...servers[0]! };
    spyOn(cleanUpQueries, "listServersToDelete").mockImplementation(async () => {
      Object.assign(servers[0]!, { removed_at: null });
      return [stale] as never;
    });
    await pass();
    expect(diary).toEqual(["day 15: bot leaves 1"]);
    expect(files.size).toBe(2);
  });
});
