import { afterEach, beforeEach, describe, expect, it, mock, setSystemTime, spyOn } from "bun:test";
import { DiscordErrorCode } from "@repo/discord-api";
import { DiscordPermission } from "@repo/discord-api/permissions";

// The real worker with a Discord that keeps members and their roles, and the
// tables in memory. Waiting moves the clock, so an hour passes in no time.

mock.module("@/env", () => ({ env: { DISCORD_BOT_TOKEN: "bot", DISCORD_GUILD_ID: "900" } }));
const reported = mock((_error: unknown, _context: string, _extra?: unknown) => {});
mock.module("@repo/sentry", () => ({ reportError: reported }));
mock.module("@repo/supabase", () => ({ supabase: {} }));

const { createDatabase } = await import("./database.fixture");
const { createDiscord, refuse, slowDown } = await import("./discord.fixture");
const { forgetPausedServers, workOnRoleGrants } = await import("./grant-worker");
const { forgetKnownProblems } = await import("./problems");
const { forgetRefusals } = await import("./refusals");
const { forgetServerRoles } = await import("./server-roles");

const START = Date.parse("2027-03-01T12:00:00.000Z");
const MINUTE = 60_000;
const ROUND = 20_000;
const realFetch = globalThis.fetch;

let db: ReturnType<typeof createDatabase>;
let discord: ReturnType<typeof createDiscord>;

const pass = () => workOnRoleGrants(new AbortController().signal);
const later = (ms: number) => setSystemTime(Date.now() + ms);
/** The job, every 20 seconds, for this long. */
async function run(ms: number): Promise<void> {
  for (const end = Date.now() + ms; Date.now() < end; ) {
    const next = Date.now() + ROUND;
    await pass();
    if (Date.now() < next) setSystemTime(next);
  }
}
/** A process that starts: it knows nothing any more. */
function restart(): void {
  forgetPausedServers();
  forgetKnownProblems();
  forgetRefusals();
  forgetServerRoles();
}
const asked = (what: string) => discord.requests.filter((request) => request.what.startsWith(what)).length;
const statesOf = () => db.grants.map((grant) => grant.state);

beforeEach(() => {
  setSystemTime(START);
  process.env.DISCORD_BOT_TOKEN = "bot";
  restart();
  reported.mockClear();
  db = createDatabase();
  db.connect();
  discord = createDiscord();
  globalThis.fetch = discord.fetch;
  spyOn(Bun, "sleep").mockImplementation(async (ms) => void later(Number(ms)));
  db.addServer("1", { twitchRoles: true });
  discord.addServer("1", ["anna", "ben"]);
});
afterEach(() => {
  mock.restore();
  globalThis.fetch = realFetch;
  setSystemTime();
});

describe("giving a role", () => {
  it("marks it first, puts it on and starts its days", async () => {
    db.addGrant({ discord_user_id: "anna", grant_days: 30 });
    discord.rules.beforeChange = () => expect(db.marks).toEqual(["1 anna 10"]);
    await pass();
    expect(discord.changes).toEqual(["+ anna 10"]);
    expect(db.grants[0]).toMatchObject({ state: "active", already_had: false, expires_at: "2027-03-31T12:00:00.000Z" });
    expect(reported).not.toHaveBeenCalled();
  });

  it("comes off again when its days are over", async () => {
    db.addGrant({ discord_user_id: "anna", grant_days: 1 });
    await pass();
    later(23 * 60 * MINUTE);
    await pass();
    expect(discord.rolesOf("1", "anna")).toEqual(["10"]);
    later(61 * MINUTE);
    await pass();
    expect(discord.rolesOf("1", "anna")).toEqual([]);
    expect(statesOf()).toEqual(["done"]);
  });

  it("never takes a role that somebody had before us", async () => {
    discord.giveByHand("1", "anna", "10");
    db.addGrant({ discord_user_id: "anna", grant_days: 1 });
    await pass();
    expect(db.grants[0]).toMatchObject({ state: "active", already_had: true });
    later(25 * 60 * MINUTE);
    await pass();
    expect(discord.changes).toEqual([]);
    expect(discord.rolesOf("1", "anna")).toEqual(["10"]);
  });

  for (const [why, answer] of [
    ["refused it", () => refuse(403, DiscordErrorCode.MissingPermissions)],
    ["asked us to wait", () => slowDown(90)],
  ] as const) {
    it(`leaves a role on that somebody gave by hand after Discord ${why}`, async () => {
      const grant = db.addGrant({ discord_user_id: "anna", grant_days: 1 });
      discord.rules.instead = (method) => (method === "PUT" ? answer() : null);
      await pass();
      discord.rules.instead = () => null;
      discord.giveByHand("1", "anna", "10");
      await run(16 * MINUTE);
      expect(grant).toMatchObject({ state: "active", already_had: true });
      later(25 * 60 * MINUTE);
      await pass();
      expect(discord.rolesOf("1", "anna")).toEqual(["10"]);
    });
  }

  it("leaves it on as well when the reason ended before Discord's answer", async () => {
    const grant = db.addGrant({ discord_user_id: "anna" });
    discord.rules.instead = (method) => {
      if (method !== "PUT") return null;
      grant.state = "take";
      return refuse(403, DiscordErrorCode.MissingPermissions);
    };
    await pass();
    discord.rules.instead = () => null;
    discord.giveByHand("1", "anna", "10");
    await run(20 * MINUTE);
    expect(grant.state).toBe("done");
    expect(discord.rolesOf("1", "anna")).toEqual(["10"]);
  });

  it("stops asking after a refusal, also when it can't be written down", async () => {
    db.addGrant({ discord_user_id: "anna", source: "twitch", rule_id: "a" });
    db.addGrant({ discord_user_id: "ben", source: "twitch", rule_id: "a" });
    db.onQuery = (name) => {
      if (name === "noteRefusedRole") throw new Error("not written down");
    };
    discord.rules.instead = (method) => (method === "PUT" ? refuse(403, DiscordErrorCode.MissingPermissions) : null);
    await run(10 * MINUTE);
    expect(asked("PUT")).toBe(1);
    expect(db.shown()).toEqual(["1 twitch_roles bot_cannot_manage_roles"]);
    expect(reported).toHaveBeenCalledTimes(1);
  });

  it("still takes a role off that went on without an answer from Discord", async () => {
    db.addGrant({ discord_user_id: "anna", grant_days: 1 });
    discord.rules.instead = (method) => {
      if (method !== "PUT") return null;
      discord.giveByHand("1", "anna", "10");
      return refuse(503, 0);
    };
    await pass();
    discord.rules.instead = () => null;
    await run(2 * MINUTE);
    later(25 * 60 * MINUTE);
    await pass();
    expect(discord.rolesOf("1", "anna")).toEqual([]);
  });

  it("leaves the role alone when it can't be marked", async () => {
    db.addGrant({ discord_user_id: "anna" });
    db.onQuery = (name) => {
      if (name === "markRoleChanges") throw new Error("database down");
    };
    await pass();
    expect(discord.changes).toEqual([]);
    expect(db.grants[0]?.already_had).toBeNull();
    expect(reported).toHaveBeenCalledTimes(1);

    db.onQuery = () => {};
    await run(16 * MINUTE);
    expect(discord.changes).toEqual(["+ anna 10"]);
  });

  it("still takes a role off that went on right before the process stopped", async () => {
    const grant = db.addGrant({ discord_user_id: "anna" });
    db.onQuery = (name) => {
      if (name === "finishGivingRole") throw new Error("stopped");
    };
    await pass();
    expect(discord.rolesOf("1", "anna")).toEqual(["10"]);
    db.onQuery = () => {};
    restart();
    await run(16 * MINUTE);
    expect(grant).toMatchObject({ state: "active", already_had: false });

    Object.assign(grant, { state: "take" });
    await run(MINUTE);
    expect(discord.rolesOf("1", "anna")).toEqual([]);
  });

  it("gives a role once with two copies of the process", async () => {
    for (let i = 0; i < 10; i++) {
      discord.join("1", `m${i}`);
      db.addGrant({ discord_user_id: `m${i}` });
    }
    await Promise.all([pass(), pass()]);
    expect([...discord.changes].sort()).toEqual(Array.from({ length: 10 }, (_, i) => `+ m${i} 10`));
  });
});

describe("taking a role off", () => {
  it("leaves it on while another reason still wants it", async () => {
    db.addGrant({ discord_user_id: "anna", already_had: false, state: "take" });
    db.addGrant({ discord_user_id: "anna", already_had: false, state: "active" });
    discord.giveByHand("1", "anna", "10");
    await run(2 * MINUTE);
    expect(discord.changes).toEqual([]);
    db.grants[1]!.state = "take";
    await run(2 * MINUTE);
    expect(discord.rolesOf("1", "anna")).toEqual([]);
  });

  it("also takes one off that can do too much by now, or that is for staff", async () => {
    db.addGrant({ discord_user_id: "anna", already_had: false, state: "take" });
    discord.giveByHand("1", "anna", "10");
    discord.role("1", "10", { permissions: String(DiscordPermission.BanMembers) });
    db.reserved = ["10"];
    await pass();
    expect(discord.changes).toEqual(["- anna 10"]);
  });

  it("marks it first, so the bot knows who took it off", async () => {
    db.addGrant({ discord_user_id: "anna", already_had: false, state: "take" });
    discord.giveByHand("1", "anna", "10");
    let marked: string[] = [];
    discord.rules.beforeChange = () => void (marked = [...db.marks]);
    await pass();
    expect(discord.changes).toEqual(["- anna 10"]);
    expect(marked).toEqual(["1 anna 10"]);
  });

  it("still does it in a server whose plan ended", async () => {
    db.servers[0]!.isActive = false;
    db.addGrant({ discord_user_id: "anna", already_had: false, state: "take" });
    db.addGrant({ discord_user_id: "anna" });
    db.addGrant({ discord_user_id: "ben" });
    discord.giveByHand("1", "anna", "10");
    await pass();
    expect(discord.changes).toEqual(["- anna 10"]);
  });
});

describe("a role that may not be given", () => {
  const rule = "rule-1";
  const waiting = () => db.addGrant({ discord_user_id: "anna", source: "twitch", rule_id: rule });

  for (const [why, code, breakIt, fixIt] of [
    [
      "is too powerful",
      "role_too_powerful",
      () => discord.role("1", "10", { permissions: String(DiscordPermission.Administrator) }),
      () => discord.role("1", "10", { permissions: "0" }),
    ],
    [
      "is above the bot",
      "role_too_high",
      () => discord.role("1", "10", { position: 60 }),
      () => discord.role("1", "10", { position: 5 }),
    ],
    [
      "belongs to an integration",
      "role_managed",
      () => discord.role("1", "10", { managed: true }),
      () => discord.role("1", "10", { managed: false }),
    ],
    ["is for staff", "role_reserved", () => void (db.reserved = ["10"]), () => void (db.reserved = [])],
  ] as const) {
    it(`${why}: a problem, no try at Discord, and the role once it's put right`, async () => {
      waiting();
      breakIt();
      await run(40 * MINUTE);
      expect(db.shown()).toEqual([`1 twitch_roles ${rule} ${code}`]);
      expect(asked("PUT")).toBe(0);
      expect(discord.refusals()).toEqual([]);

      fixIt();
      await run(16 * MINUTE);
      expect(discord.changes).toEqual(["+ anna 10"]);
      expect(db.shown()).toEqual([]);
    });
  }

  it("lets a role that moderates go to the channel's moderators only", async () => {
    discord.role("1", "10", { permissions: String(DiscordPermission.ModerateMembers) });
    db.addRule({ id: "mods", kind: "moderator" });
    db.addRule({ id: "followers", kind: "follower" });
    db.addGrant({ discord_user_id: "anna", source: "twitch", rule_id: "mods" });
    db.addGrant({ discord_user_id: "ben", source: "twitch", rule_id: "followers" });
    await pass();
    expect(discord.changes).toEqual(["+ anna 10"]);
    expect(db.shown()).toEqual(["1 twitch_roles followers role_too_powerful"]);
  });

  it("doesn't hold up the other roles of the server, however many wait for it", async () => {
    discord.role("1", "11", { position: 60 });
    for (let i = 0; i < 300; i++)
      db.addGrant({ discord_user_id: `x${i}`, role_id: "11", source: "twitch", rule_id: "high" });
    db.addGrant({ discord_user_id: "anna" });
    await run(MINUTE);
    expect(discord.changes).toEqual(["+ anna 10"]);
  });

  it("notices a role that moved while the bot was looking at a server it knows", async () => {
    db.addGrant({ discord_user_id: "ben" });
    await pass();
    discord.role("1", "10", { position: 60 });
    waiting();
    await run(40 * MINUTE);
    // Discord said no once. After that our own look says so.
    expect(discord.refusals().length).toBe(1);
    expect(db.shown()).toEqual([`1 twitch_roles ${rule} role_too_high`]);
  });

  it("is given at once when it was put right a moment ago", async () => {
    discord.role("1", "10", { position: 60 });
    waiting();
    await pass();
    later(10_000);
    discord.role("1", "10", { position: 5 });
    db.addGrant({ discord_user_id: "ben", source: "twitch", rule_id: rule });
    await pass();
    expect(discord.changes).toEqual(["+ ben 10"]);
  });

  it("waits for another role when it was deleted, and closes what nobody can put right", async () => {
    waiting();
    db.addGrant({ discord_user_id: "ben", role_id: "11", state: "take", already_had: false });
    db.addGrant({ discord_user_id: "anna", role_id: "11", source: "workflow" });
    discord.deleteRole("1", "10");
    discord.deleteRole("1", "11");
    await run(20 * MINUTE);
    expect(db.shown()).toEqual([`1 twitch_roles ${rule} role_gone`]);
    expect(statesOf()).toEqual(["give", "done", "done"]);
    expect(asked("PUT") + asked("DELETE")).toBe(0);
  });
});

describe("Discord says no, or nothing", () => {
  it("shows that the bot misses Manage Roles, once for the whole server", async () => {
    discord.role("1", "50", { permissions: "0" });
    db.addGrant({ discord_user_id: "anna", source: "twitch", rule_id: "a" });
    db.addGrant({ discord_user_id: "ben", source: "twitch", rule_id: "b", role_id: "11" });
    await run(20 * MINUTE);
    expect(db.shown()).toEqual(["1 twitch_roles bot_cannot_manage_roles"]);

    discord.role("1", "50", { permissions: String(DiscordPermission.ManageRoles) });
    await run(16 * MINUTE);
    expect([...discord.changes].sort()).toEqual(["+ anna 10", "+ ben 11"]);
    expect(db.shown()).toEqual([]);
  });

  it("keeps a server without answers away from the others, and comes back to it", async () => {
    db.addServer("2");
    discord.addServer("2", ["carl"]);
    db.addGrant({ discord_user_id: "anna" });
    db.addGrant({ discord_user_id: "ben" });
    db.addGrant({ guild_id: "2", discord_user_id: "carl" });
    discord.rules.instead = (_, path) => (path.startsWith("/guilds/1") ? refuse(503, 0) : null);
    await pass();
    expect(discord.changes).toEqual(["+ carl 10"]);
    expect(db.shown()).toEqual([]);

    discord.rules.instead = () => null;
    await run(2 * MINUTE);
    expect([...discord.changes].sort()).toEqual(["+ anna 10", "+ ben 10", "+ carl 10"]);
  });

  it("waits as long as a rate limit says", async () => {
    db.addGrant({ discord_user_id: "anna" });
    discord.rules.instead = (method) => (method === "PUT" ? slowDown(90) : null);
    await pass();
    discord.rules.instead = () => null;
    await run(MINUTE);
    expect(discord.changes).toEqual([]);
    await run(MINUTE);
    expect(discord.changes).toEqual(["+ anna 10"]);
  });

  it("also leaves new roles for later in a server that has to wait", async () => {
    db.addGrant({ discord_user_id: "anna" });
    discord.rules.instead = (method) => (method === "PUT" ? refuse(403, DiscordErrorCode.MissingPermissions) : null);
    await pass();
    const before = discord.requests.length;
    db.addGrant({ discord_user_id: "ben" });
    await run(10 * MINUTE);
    expect(discord.requests.length).toBe(before);
    discord.rules.instead = () => null;
    await run(6 * MINUTE);
    expect([...discord.changes].sort()).toEqual(["+ anna 10", "+ ben 10"]);
  });

  it("leaves a server alone that the bot isn't in", async () => {
    db.addGrant({ discord_user_id: "anna" });
    discord.removeServer("1");
    await run(60 * MINUTE);
    expect(statesOf()).toEqual(["give"]);
    expect(asked("GET /guilds")).toBeLessThan(20);
    expect(db.shown()).toEqual([]);
  });
});

describe("people who aren't in the server", () => {
  it("keeps a reward for somebody who left, and gives it when they are back", async () => {
    db.addViewer("1", "anna");
    db.addGrant({ discord_user_id: "anna", twitch_user_id: "t-anna" });
    db.addGrant({ discord_user_id: "anna", twitch_user_id: "t-anna", source: "twitch", rule_id: "a", role_id: "11" });
    discord.leave("1", "anna");
    await run(MINUTE);
    expect(statesOf()).toEqual(["waiting", "done"]);
    expect(db.viewers).toEqual([]);

    discord.join("1", "anna");
    db.addViewer("1", "anna");
    await run(MINUTE);
    expect(discord.changes).toEqual(["+ anna 10"]);
  });

  it("does the same for a deleted Discord account, and goes on with the others", async () => {
    db.addGrant({ discord_user_id: "gone", source: "twitch" });
    db.addGrant({ discord_user_id: "anna" });
    discord.rules.instead = (_, path) =>
      path.includes("/members/gone") ? refuse(404, DiscordErrorCode.UnknownUser) : null;
    await pass();
    expect(statesOf()).toEqual(["done", "active"]);

    db.addGrant({ discord_user_id: "gone", state: "take", already_had: false });
    await pass();
    expect(statesOf()).toEqual(["done", "active", "done"]);
    expect(reported).not.toHaveBeenCalled();
  });

  it("files a birthday role under birthdays, and takes it off when the day is over", async () => {
    const grant = db.addGrant({ discord_user_id: "anna", source: "birthday", source_key: "birthday:1:anna:2027", expires_at: new Date(Date.now() + 24 * 60 * MINUTE).toISOString() });
    discord.rules.instead = (method) => (method === "PUT" ? refuse(403, DiscordErrorCode.MissingPermissions) : null);
    await pass();
    expect(db.shown().map((line) => line.split(" ").slice(0, 2))).toEqual([["1", "birthdays"]]);
    discord.rules.instead = () => null;
    await run(16 * MINUTE);
    expect(discord.rolesOf("1", "anna")).toEqual(["10"]);
    expect(db.shown()).toEqual([]);
    later(24 * 60 * MINUTE);
    await pass();
    expect(discord.rolesOf("1", "anna")).toEqual([]);
    expect(grant.state).toBe("done");
  });

  it("tells a streamer who isn't in their own server, and waits for them", async () => {
    const grant = db.addGrant({ discord_user_id: "streamer", source: "live", source_key: "live:1:s1:10" });
    await run(5 * MINUTE);
    expect(db.shown()).toEqual(["1 live_role streamer_not_in_server"]);
    expect(grant.state).toBe("give");
    discord.join("1", "streamer");
    await run(16 * MINUTE);
    expect(discord.changes).toEqual(["+ streamer 10"]);
    expect(db.shown()).toEqual([]);
  });
});

describe("a large server", () => {
  it("gets one change a second at most, and doesn't keep a small one waiting", async () => {
    for (let i = 0; i < 200; i++) {
      discord.join("1", `m${i}`);
      db.addGrant({ discord_user_id: `m${i}` });
    }
    await pass();
    // So the pass is over before the next one is due.
    expect(Date.now() - START).toBeLessThanOrEqual(16_000);
    setSystemTime(START + ROUND);
    await run(MINUTE);
    const changed = discord.requests.filter(({ what }) => what.startsWith("PUT")).map(({ at }) => at);
    expect(changed.length).toBeGreaterThanOrEqual(45);
    for (const [i, at] of changed.entries()) if (i > 0) expect(at - changed[i - 1]!).toBeGreaterThanOrEqual(1_000);

    db.addServer("2");
    discord.addServer("2", ["carl"]);
    db.addGrant({ guild_id: "2", discord_user_id: "carl" });
    await run(ROUND);
    expect(discord.rolesOf("2", "carl")).toEqual(["10"]);
    await run(5 * MINUTE);
    expect(discord.withRole("1", "10")).toHaveLength(200);
  });

  it("gives the rest back when the process stops", async () => {
    for (const discord_user_id of ["anna", "ben"]) db.addGrant({ discord_user_id });
    const stopping = new AbortController();
    discord.rules.beforeChange = () => stopping.abort();
    await workOnRoleGrants(stopping.signal);
    expect(discord.changes).toEqual(["+ anna 10"]);
    restart();
    discord.rules.beforeChange = () => {};
    await pass();
    expect(discord.changes).toEqual(["+ anna 10", "+ ben 10"]);
  });
});

it("never touches StreamWizard's own server", async () => {
  db.addServer("900");
  discord.addServer("900", ["anna"]);
  db.addGrant({ guild_id: "900", discord_user_id: "anna" });
  await pass();
  expect(discord.requests).toEqual([]);
  expect(reported).toHaveBeenCalledTimes(1);
});
