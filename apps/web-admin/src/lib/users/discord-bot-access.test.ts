import { afterAll, beforeEach, describe, expect, mock, spyOn, test } from "bun:test";
import type { DiscordServer, ListedDiscordServer } from "@repo/supabase/queries/discord/servers/servers";
import type { AdminContext } from "@/lib/auth/admin-context";

// A user's Discord servers after a plan change, a ban or an unban: the ones
// that came back start from now, and the bot looks at all of them again.

const USER = "22222222-0000-4000-8000-000000000002";
const client = {} as AdminContext["adminClient"];

let servers: ListedDiscordServer[];
let restarted: string[];
let told: string[];
let reports: string[];
let broken: Set<string>;
let bot: Awaited<ReturnType<typeof import("@/lib/discord/bot-bridge").discordBot.refreshServer>>;

const server = (guildId: string, state: ListedDiscordServer["state"]): ListedDiscordServer => ({
  state,
  server: { guild_id: guildId } as DiscordServer,
});

const realSentry = await import("@repo/sentry");
mock.module("@repo/sentry", () => ({ ...realSentry, reportError: (_error: unknown, context: string) => void reports.push(context) }));
const queries = await import("@repo/supabase/queries/discord/servers/servers");
spyOn(queries, "listServersOfUser").mockImplementation(async (_client, userId) => {
  if (broken.has("list")) throw new Error("db down");
  expect(userId).toBe(USER);
  return servers;
});
spyOn(queries, "restartServer").mockImplementation(async (_client, guildId) => {
  if (broken.has(guildId)) throw new Error("db down");
  restarted.push(guildId);
});
spyOn((await import("@/lib/discord/bot-bridge")).discordBot, "refreshServer").mockImplementation(async (guildId) => {
  told.push(guildId);
  return bot;
});

const { applyDiscordBotAccess } = await import("./discord-bot-access");

beforeEach(() => {
  servers = [server("1", "active"), server("2", "active"), server("3", "ended"), server("4", "removed")];
  restarted = [];
  told = [];
  reports = [];
  broken = new Set();
  bot = { ok: true, data: { ok: true } };
});
afterAll(() => mock.restore());

describe("a change that can bring servers back", () => {
  test("restarts only the ones that came back, and tells the bot about each server it is in", async () => {
    expect(await applyDiscordBotAccess(client, USER, new Set(["1"]))).toEqual([]);
    expect(restarted).toEqual(["2"]);
    expect(told).toEqual(["1", "2", "3"]);
  });

  test("says so when one couldn't be restarted, and still does the rest", async () => {
    broken.add("1");
    expect(await applyDiscordBotAccess(client, USER, new Set())).toEqual([expect.stringContaining("while it was off")]);
    expect(restarted).toEqual(["2"]);
    expect(told).toEqual(["1", "2", "3"]);
    expect(reports).toEqual(["discord-bot-access.restart"]);
  });

  test("says what may go wrong when the servers can't be read", async () => {
    broken.add("list");
    expect(await applyDiscordBotAccess(client, USER, new Set())).toEqual([
      expect.stringContaining("while it was off"),
      expect.stringContaining("within a few minutes"),
    ]);
    expect(reports).toEqual(["discord-bot-access.servers"]);
  });
});

test("a change that only takes access away restarts nothing", async () => {
  expect(await applyDiscordBotAccess(client, USER)).toEqual([]);
  expect(restarted).toEqual([]);
  expect(told).toEqual(["1", "2", "3"]);
});

test("a bot that can't be reached is one warning, however many servers they have", async () => {
  bot = { ok: false, reason: "unreachable", error: "Couldn't reach the bot. Try again in a minute." };
  expect(await applyDiscordBotAccess(client, USER)).toEqual([expect.stringContaining("within a few minutes")]);
});

test("a bot that is out of the server already has nothing to be warned about", async () => {
  bot = { ok: false, reason: "refused", code: "not_in_server", error: "The bot isn't in that server." };
  expect(await applyDiscordBotAccess(client, USER)).toEqual([]);
});

test("without servers there is nothing to say", async () => {
  servers = [];
  bot = { ok: false, reason: "unreachable", error: "" };
  expect(await applyDiscordBotAccess(client, USER, new Set())).toEqual([]);
  expect(told).toEqual([]);
});
