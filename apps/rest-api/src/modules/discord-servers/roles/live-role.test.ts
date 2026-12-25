import { afterEach, beforeEach, describe, expect, it, mock, setSystemTime, spyOn } from "bun:test";
import * as liveQueries from "@repo/supabase/queries/stream/live-status";

// An evening of streaming in a streamer's own servers: the events, the repair
// every minute and the worker every 20 seconds, with a Discord that keeps who
// has which role.

mock.module("@/env", () => ({ env: { DISCORD_BOT_TOKEN: "bot", DISCORD_GUILD_ID: "900" } }));
const reported = mock((_error: unknown, _context: string, _extra?: unknown) => {});
mock.module("@repo/sentry", () => ({ reportError: reported }));
mock.module("@repo/supabase", () => ({ supabase: {} }));

const { createDatabase } = await import("./database.fixture");
const { createDiscord } = await import("./discord.fixture");
const { forgetPausedServers, workOnRoleGrants } = await import("./grant-worker");
const { liveRoleOnStreamEnd, liveRoleOnStreamStart, repairLiveRoles } = await import("./live-role");
const { forgetKnownProblems } = await import("./problems");
const { forgetServerRoles } = await import("./server-roles");

const START = Date.parse("2027-03-01T19:00:00.000Z");
const MINUTE = 60_000;
const realFetch = globalThis.fetch;

let db: ReturnType<typeof createDatabase>;
let discord: ReturnType<typeof createDiscord>;

const goesOn = () => new AbortController().signal;
async function minutes(count: number): Promise<void> {
  for (const end = Date.now() + count * MINUTE; Date.now() < end; ) {
    const next = Date.now() + MINUTE;
    await repairLiveRoles(goesOn());
    for (let round = 0; round < 3; round++) await workOnRoleGrants(goesOn());
    setSystemTime(Math.max(next, Date.now()));
  }
}
const start = (streamId: string, broadcasterId = "chan") => {
  db.live.set(broadcasterId, streamId);
  return liveRoleOnStreamStart({ broadcasterId, userId: "user", streamId, startedAt: new Date() }, []);
};
const stop = (streamId: string | null, broadcasterId = "chan") => {
  db.live.delete(broadcasterId);
  return liveRoleOnStreamEnd({ broadcasterId, userId: "user", streamId, endedAt: new Date() }, []);
};
const has = (guildId = "1") => discord.rolesOf(guildId, "streamer");

beforeEach(() => {
  setSystemTime(START);
  process.env.DISCORD_BOT_TOKEN = "bot";
  for (const forget of [forgetPausedServers, forgetKnownProblems, forgetServerRoles]) forget();
  reported.mockClear();
  db = createDatabase();
  db.connect();
  discord = createDiscord();
  globalThis.fetch = discord.fetch;
  spyOn(Bun, "sleep").mockImplementation(async (ms) => void setSystemTime(Date.now() + Number(ms)));
  db.twitch.set("user", { id: "chan", scopes: [] });
  db.discordOf.set("user", "streamer");
  db.addServer("1", { userId: "user", liveRole: true });
  discord.addServer("1", ["streamer", "helper"]);
});
afterEach(() => {
  mock.restore();
  globalThis.fetch = realFetch;
  setSystemTime();
});

describe("a stream", () => {
  it("gives the role for as long as it lasts, once", async () => {
    await start("s1");
    await minutes(90);
    expect(has()).toEqual(["10"]);
    await stop("s1");
    await minutes(1);
    expect(has()).toEqual([]);
    expect(discord.changes).toEqual(["+ streamer 10", "- streamer 10"]);
    expect(reported).not.toHaveBeenCalled();
  });

  it("does it in each server of the streamer, and in nobody else's", async () => {
    db.addServer("2", { userId: "user", liveRole: true, liveRoleId: "11" });
    db.addServer("3", { userId: "user", liveRole: false });
    db.addServer("4", { userId: "other", liveRole: true });
    for (const guildId of ["2", "3", "4"]) discord.addServer(guildId, ["streamer"]);
    await start("s1");
    await minutes(3);
    expect(["1", "2", "3", "4"].map(has)).toEqual([["10"], ["11"], [], []]);
  });

  it("finds the streamer's servers when only the channel is known", async () => {
    db.twitch.set("other", { id: "another-chan", scopes: [] });
    db.addServer("4", { userId: "other", liveRole: true });
    await liveRoleOnStreamStart({ broadcasterId: "chan", streamId: "s1", startedAt: new Date() }, []);
    expect(db.grants.map((grant) => grant.guild_id)).toEqual(["1"]);
  });

  it("keeps the role on when the next one starts right after, whichever event comes first", async () => {
    await start("s1");
    await minutes(5);
    await start("s2");
    await liveRoleOnStreamEnd({ broadcasterId: "chan", streamId: "s1", endedAt: new Date() }, []);
    await minutes(5);
    expect(has()).toEqual(["10"]);
    expect(discord.changes).toEqual(["+ streamer 10"]);
    await stop("s2");
    await minutes(1);
    expect(has()).toEqual([]);
  });

  it("takes nothing from a streamer who has the role already", async () => {
    discord.giveByHand("1", "streamer", "10");
    await start("s1");
    await minutes(5);
    await stop("s1");
    await minutes(5);
    expect(discord.changes).toEqual([]);
    expect(has()).toEqual(["10"]);
  });
});

describe("what no event tells", () => {
  it("gives the role for a stream that was running when the switch went on, and for a start nobody saw", async () => {
    db.servers[0]!.liveRole = false;
    await start("s1");
    await minutes(5);
    expect(has()).toEqual([]);
    db.servers[0]!.liveRole = true;
    await minutes(1);
    expect(has()).toEqual(["10"]);
  });

  it("takes it back after an end nobody saw, or one that doesn't say which stream it was", async () => {
    await start("s1");
    await minutes(2);
    await stop(null);
    await minutes(1);
    expect(has()).toEqual([]);
  });

  it("swaps the role when another one is picked during the stream", async () => {
    await start("s1");
    await minutes(2);
    db.servers[0]!.liveRoleId = "11";
    await minutes(1);
    expect(has()).toEqual(["11"]);
    await stop("s1");
    await minutes(1);
    expect(has()).toEqual([]);
  });

  for (const [what, change] of [
    ["the switch goes off", { liveRole: false }],
    ["the server's plan ends", { isActive: false }],
    ["no role is chosen any more", { liveRoleId: null }],
  ] as const) {
    it(`takes it back when ${what} during the stream`, async () => {
      await start("s1");
      await minutes(2);
      Object.assign(db.servers[0]!, change);
      await minutes(1);
      expect(has()).toEqual([]);
    });
  }

  it("takes nothing back while the database can't say who is live", async () => {
    await start("s1");
    await minutes(2);
    db.onQuery = (name) => {
      if (name === "getLiveBroadcasters") throw new Error("database down");
    };
    await expect(repairLiveRoles(goesOn())).rejects.toThrow("database down");
    db.onQuery = () => {};
    await minutes(1);
    expect(discord.changes).toEqual(["+ streamer 10"]);
  });

  it("asks about the channel itself before it takes the role of a stream that isn't in the list", async () => {
    await start("s1");
    await minutes(2);
    spyOn(liveQueries, "getLiveBroadcasters").mockResolvedValue([]);
    await minutes(2);
    expect(discord.changes).toEqual(["+ streamer 10"]);
  });

  it("keeps the role of a stream that started while it was looking", async () => {
    let asked = false;
    db.onQuery = (name) => {
      if (name !== "getLiveBroadcasters" || asked) return;
      asked = true;
      // The list of who is live is read, and right after it the stream starts.
      queueMicrotask(() => void start("s1"));
    };
    await repairLiveRoles(goesOn());
    db.onQuery = () => {};
    await minutes(3);
    expect(discord.changes).toEqual(["+ streamer 10"]);
  });
});

describe("who gets it", () => {
  it("is whoever added the bot when the streamer has no Discord account here", async () => {
    db.discordOf.clear();
    db.servers[0]!.addedBy = "helper";
    await start("s1");
    await minutes(1);
    expect(discord.withRole("1", "10")).toEqual(["helper"]);
  });

  it("is a problem on the dashboard when nobody is known, also while offline, and works once they connect", async () => {
    db.discordOf.clear();
    db.servers[0]!.addedBy = null;
    await minutes(1);
    expect(db.shown()).toEqual(["1 live_role no_discord_account"]);
    await start("s1");
    await minutes(1);
    expect(db.grants).toEqual([]);

    db.discordOf.set("user", "streamer");
    await minutes(1);
    expect(has()).toEqual(["10"]);
    expect(db.shown()).toEqual([]);
  });

  it("asks for a role when none is chosen, and for a Twitch channel when there is none", async () => {
    db.servers[0]!.liveRoleId = null;
    await minutes(1);
    expect(db.shown()).toEqual(["1 live_role no_role_chosen"]);
    db.servers[0]!.liveRoleId = "10";
    db.twitch.clear();
    await minutes(1);
    expect(db.shown()).toEqual(["1 live_role twitch_not_connected"]);
  });
});

it("does the other servers when one fails, and that one a minute later", async () => {
  db.addServer("2", { userId: "user", liveRole: true });
  discord.addServer("2", ["streamer"]);
  let fails = 1;
  db.onQuery = (name) => {
    if (name === "requestLiveRole" && fails-- > 0) throw new Error("a query that failed");
  };
  await start("s1");
  expect(db.grants.map((grant) => grant.guild_id)).toEqual(["2"]);
  expect(reported).toHaveBeenCalledTimes(1);
  await minutes(1);
  expect([has("1"), has("2")]).toEqual([["10"], ["10"]]);
});

it("asks for the role once with two copies of the process", async () => {
  db.live.set("chan", "s1");
  await Promise.all([start("s1"), repairLiveRoles(goesOn()), repairLiveRoles(goesOn())]);
  expect(db.grants).toHaveLength(1);
});

it("throws when the servers can't be read, for whoever hands it to the background", async () => {
  db.onQuery = () => {
    throw new Error("database down");
  };
  await expect(start("s1")).rejects.toThrow("database down");
  await expect(stop("s1")).rejects.toThrow("database down");
});
