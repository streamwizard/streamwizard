import { afterEach, beforeEach, expect, it, mock, setSystemTime, spyOn } from "bun:test";
import { DiscordErrorCode } from "@repo/discord-api";

// Discord blocks an address after 10,000 refusals in 10 minutes. The worst
// cases for the two jobs that ask it about roles: every server says no.

mock.module("@/env", () => ({ env: { DISCORD_BOT_TOKEN: "bot", DISCORD_GUILD_ID: "900" } }));
mock.module("@repo/sentry", () => ({ reportError: () => {} }));
mock.module("@repo/supabase", () => ({ supabase: {} }));

const pace = await import("../discord-pace");
const { checkRoles, forgetCheckedServers } = await import("./check-roles");
const { createDatabase } = await import("./database.fixture");
const { createDiscord, refuse } = await import("./discord.fixture");
const { forgetPausedServers, workOnRoleGrants } = await import("./grant-worker");
const { forgetKnownProblems } = await import("./problems");
const { forgetRefusals } = await import("./refusals");
const { forgetServerRoles } = await import("./server-roles");

const MINUTE = 60_000;
/** More than the limit has room for. */
const SERVERS = 1_200;
const realFetch = globalThis.fetch;
let discord: ReturnType<typeof createDiscord>;

/** A job, once per this many milliseconds, for a number of minutes. */
async function run(job: (signal: AbortSignal) => Promise<void>, everyMs: number, minutes: number): Promise<void> {
  for (const end = Date.now() + minutes * MINUTE; Date.now() < end; ) {
    const next = Date.now() + everyMs;
    await job(new AbortController().signal);
    setSystemTime(Math.max(next, Date.now()));
  }
}

beforeEach(() => {
  setSystemTime(Date.parse("2027-03-01T12:00:00.000Z"));
  process.env.DISCORD_BOT_TOKEN = "bot";
  for (const forget of [
    forgetCheckedServers,
    forgetPausedServers,
    forgetKnownProblems,
    forgetRefusals,
    forgetServerRoles,
  ])
    forget();
  const db = createDatabase();
  db.connect();
  discord = createDiscord();
  globalThis.fetch = discord.fetch;
  // The pace counts real time.
  spyOn(pace, "takeTurn").mockResolvedValue(true);
  spyOn(Bun, "sleep").mockImplementation(async (ms) => void setSystemTime(Date.now() + Number(ms)));
  for (let i = 1; i <= SERVERS; i++) {
    db.addServer(`${1000 + i}`, { liveRole: true });
    discord.addServer(`${1000 + i}`, ["anna"]);
    db.addGrant({ guild_id: `${1000 + i}`, discord_user_id: "anna" });
  }
});
afterEach(() => {
  mock.restore();
  globalThis.fetch = realFetch;
  setSystemTime();
});

it("stops changing roles when every change is refused, though our own look saw nothing wrong", async () => {
  discord.rules.instead = (method) => (method === "PUT" ? refuse(403, DiscordErrorCode.MissingPermissions) : null);
  await run(workOnRoleGrants, 20_000, 9);
  expect(discord.refusals().length).toBeGreaterThanOrEqual(300);
  expect(discord.refusals().length).toBeLessThan(310);
  await run(workOnRoleGrants, 20_000, 6);
  expect(discord.refusals().length).toBeLessThan(620);
});

it("stops when Discord doesn't know the bot's token any more", async () => {
  discord.rules.instead = () => refuse(401, 0);
  await run(workOnRoleGrants, 20_000, 9);
  expect(discord.refusals().length).toBeGreaterThanOrEqual(300);
  expect(discord.refusals().length).toBeLessThanOrEqual(2_700);
});

it("stops looking at servers that all refuse it", async () => {
  discord.rules.instead = (_, path) => (path === "/users/@me" ? null : refuse(403, 50001));
  await run(checkRoles, MINUTE, 9);
  // A look at a server is three questions.
  expect(discord.refusals().length).toBeGreaterThanOrEqual(900);
  expect(discord.refusals().length).toBeLessThan(950);
});
