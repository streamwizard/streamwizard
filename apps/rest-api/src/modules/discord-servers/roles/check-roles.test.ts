import { afterEach, beforeEach, describe, expect, it, mock, setSystemTime } from "bun:test";
import { DiscordPermission } from "@repo/discord-api/permissions";

// What the dashboard says about the roles a streamer picked, before anybody
// has to get one.

mock.module("@/env", () => ({ env: { DISCORD_BOT_TOKEN: "bot", DISCORD_GUILD_ID: "900" } }));
const reported = mock((_error: unknown, _context: string, _extra?: unknown) => {});
mock.module("@repo/sentry", () => ({ reportError: reported }));
mock.module("@repo/supabase", () => ({ supabase: {} }));

const { supabase } = await import("@repo/supabase");
const problemQueries = await import("@repo/supabase/queries/discord/servers/problems");
const { checkRoles, forgetCheckedServers } = await import("./check-roles");
const { createDatabase } = await import("./database.fixture");
const { createDiscord, refuse } = await import("./discord.fixture");
const { forgetKnownProblems, showProblem } = await import("./problems");
const { forgetRefusals } = await import("./refusals");
const { forgetServerRoles } = await import("./server-roles");

const MINUTE = 60_000;
const realFetch = globalThis.fetch;
let db: ReturnType<typeof createDatabase>;
let discord: ReturnType<typeof createDiscord>;

/** The job, every minute, for this long. */
async function minutes(count: number): Promise<void> {
  for (let minute = 0; minute < count; minute++) {
    await checkRoles(new AbortController().signal);
    setSystemTime(Date.now() + MINUTE);
  }
}

beforeEach(() => {
  setSystemTime(Date.parse("2027-03-01T12:00:00.000Z"));
  process.env.DISCORD_BOT_TOKEN = "bot";
  for (const forget of [forgetCheckedServers, forgetKnownProblems, forgetRefusals, forgetServerRoles]) forget();
  reported.mockClear();
  db = createDatabase();
  db.connect();
  discord = createDiscord();
  globalThis.fetch = discord.fetch;
  db.addServer("1", { userId: "user", twitchRoles: true, liveRole: true, liveRoleId: "12" });
  discord.addServer("1");
  db.twitch.set("user", { id: "chan", scopes: ["moderator:read:followers", "channel:manage:vips"] });
  db.addRule({ id: "f", kind: "follower", role_id: "10" });
  db.addRule({ id: "v", kind: "vip", role_id: "11" });
});
afterEach(() => {
  mock.restore();
  globalThis.fetch = realFetch;
  setSystemTime();
});

it("is quiet about a server where everything is fine, and looks at it 4 times an hour", async () => {
  await minutes(60);
  expect(db.shown()).toEqual([]);
  expect(discord.requests.filter(({ what }) => what === "GET /guilds/1/roles").length).toBe(4);
  expect(reported).not.toHaveBeenCalled();
});

it("shows what is wrong with each role, and stops within minutes after it's put right", async () => {
  discord.role("1", "10", { permissions: String(DiscordPermission.ManageGuild) });
  discord.role("1", "11", { position: 70 });
  discord.deleteRole("1", "12");
  await minutes(1);
  expect(db.shown()).toEqual([
    "1 live_role role_gone",
    "1 twitch_roles f role_too_powerful",
    "1 twitch_roles v role_too_high",
  ]);

  discord.role("1", "10", { permissions: "0" });
  discord.role("1", "11", { position: 4 });
  db.servers[0]!.liveRoleId = "11";
  await minutes(3);
  expect(db.shown()).toEqual([]);
});

it("says once that the bot can't manage roles, not per role", async () => {
  discord.role("1", "50", { permissions: "0" });
  await minutes(1);
  expect(db.shown()).toEqual(["1 live_role bot_cannot_manage_roles", "1 twitch_roles bot_cannot_manage_roles"]);
  discord.role("1", "50", { permissions: String(DiscordPermission.ManageRoles) });
  await minutes(3);
  expect(db.shown()).toEqual([]);
});

describe("what Twitch has to allow", () => {
  it("is asked for per rule, and any of the permissions for it will do", async () => {
    db.addRule({ id: "m", kind: "moderator" });
    db.addRule({ id: "r", kind: "reward", reward_id: "x" });
    await minutes(1);
    expect(db.shown()).toEqual([
      "1 twitch_roles m twitch_permission_missing",
      "1 twitch_roles r twitch_permission_missing",
    ]);
    db.twitch.set("user", {
      id: "chan",
      scopes: ["moderator:read:followers", "channel:read:vips", "moderation:read", "channel:read:redemptions"],
    });
    await minutes(3);
    expect(db.shown()).toEqual([]);
  });

  it("isn't guessed at while it's unknown", async () => {
    db.twitch.set("user", { id: "chan", scopes: null });
    await minutes(1);
    expect(db.shown()).toEqual([]);
  });

  it("needs a Twitch channel first", async () => {
    db.twitch.clear();
    await minutes(1);
    expect(db.shown()).toEqual(["1 twitch_roles twitch_not_connected"]);

    db.twitch.set("user", { id: "chan", scopes: ["moderator:read:followers", "channel:manage:vips"] });
    await minutes(3);
    expect(db.shown()).toEqual([]);
  });
});

it("forgets a problem that nobody met for a while, also with the switches off", async () => {
  await showProblem({ guildId: "1", feature: "twitch_roles", subjectId: "77" }, "role_too_high");
  // Somebody else's code: they take it away themselves.
  const theirs = { guildId: "1", feature: "twitch_roles", code: "not_ours", detail: "" } as const;
  await problemQueries.reportProblem(supabase, theirs);
  Object.assign(db.servers[0]!, { twitchRoles: false, liveRole: false });
  await minutes(40);
  expect(db.shown()).toEqual(["1 twitch_roles 77 role_too_high", "1 twitch_roles not_ours"]);
  await minutes(25);
  expect(db.shown()).toEqual(["1 twitch_roles not_ours"]);
});

it("changes nothing on the dashboard while Discord doesn't answer", async () => {
  discord.deleteRole("1", "10");
  await minutes(1);
  discord.rules.instead = () => refuse(503, 0);
  await minutes(55);
  expect(db.shown()).toEqual(["1 twitch_roles f role_gone"]);
  expect(reported).toHaveBeenCalledTimes(1);
});
