import { afterAll, beforeEach, describe, expect, setSystemTime, spyOn, test } from "bun:test";
import * as sentry from "@repo/sentry";
import * as servers from "@repo/supabase/queries/discord/servers/servers";
import { env } from "@/lib/env";
import { fakeDiscord } from "../../../../test/fake-discord";

const USER = "user-1";
const ME = "500000000000000011";
const MANAGE_SERVER = "32";
Object.assign(env, { DISCORD_BOT_TOKEN: "bot-token" });

const discord = fakeDiscord();
const getOwn = spyOn(servers, "getServerOfUser");
const getState = spyOn(servers, "getServerState");
const getBlock = spyOn(servers, "getServerBlock");
const report = spyOn(sentry, "reportError");
afterAll(() => {
  for (const spy of [getOwn, getState, getBlock, report]) spy.mockRestore();
  discord.restore();
  setSystemTime();
});
const { checkDiscordServer, forgetManagers } = await import("./access");

/** A server of its own for every test, so nothing remembers an answer of another one. */
let guildId = "";
let last = 500;
const row = (more: object = {}) => ({ guild_id: guildId, user_id: USER, name: "Server", added_by_discord_user_id: ME, removed_at: null, access_lost_at: null, ...more }) as never;
const permission = () => `GET /guilds/${guildId}/permissions/member/${ME}`;
const guild = () => `GET /guilds/${guildId}`;

/** What the database says about it. */
function given(more: object = {}, state: "active" | "ended" = "active") {
  getOwn.mockResolvedValue(row(more));
  getState.mockResolvedValue({ state, server: row(more), settings: { guild_id: guildId }, limits: { max_servers: 3 }, broadcasterId: "1" } as never);
}
/** The status, and why when it is stopped. */
async function check(userId = USER) {
  const access = await checkDiscordServer(userId, guildId);
  return access.status === "stopped" ? access.why : access.status;
}

beforeEach(() => {
  setSystemTime();
  guildId = `500000000000000${(last += 1)}`;
  for (const spy of [getOwn, getState, getBlock, report]) spy.mockReset();
  getBlock.mockResolvedValue(null);
  report.mockReturnValue(undefined);
  given();
  discord.answer({
    [permission()]: () => Response.json({ permissions: MANAGE_SERVER }),
    [guild()]: () => Response.json({ id: guildId, owner_id: "500000000000000012" }),
  });
});

test("a server of theirs that works comes with its settings and limits", async () => {
  expect(await checkDiscordServer(USER, guildId)).toMatchObject({ status: "active", settings: { guild_id: guildId }, limits: { max_servers: 3 } });
  expect(getOwn.mock.calls[0]!.slice(1)).toEqual([USER, guildId]);
});

describe("a server that isn't theirs", () => {
  test("is the same as one that doesn't exist, and Discord isn't asked about it", async () => {
    getOwn.mockResolvedValue(null);
    expect(await checkDiscordServer("user-2", guildId)).toEqual({ status: "not_found" });
    // Somebody else got it between the two reads.
    given();
    getState.mockResolvedValue({ state: "active", server: row({ user_id: "user-2" }) } as never);
    expect(await checkDiscordServer(USER, guildId)).toEqual({ status: "not_found" });
    expect(discord.calls).toEqual([]);
  });

  test("an id that can't be a server isn't looked up", async () => {
    for (const id of ["", "1", "../500000000000000101", "500000000000000101 or 1=1"]) {
      expect(await checkDiscordServer(USER, id)).toEqual({ status: "not_found" });
    }
    expect(getOwn).not.toHaveBeenCalled();
  });
});

describe("a server of theirs that is stopped says why", () => {
  test.each([
    ["removed", { removed_at: "2026-12-01" }, null],
    ["blocked", { access_lost_at: "2026-12-01" }, { guild_id: "1" }],
    // The bot leaves as soon as staff switch it off.
    ["blocked", { removed_at: "2026-12-01" }, { guild_id: "1" }],
    ["access_lost", { access_lost_at: "2026-12-01" }, null],
    ["no_plan", {}, null],
  ])("%s", async (why, more, block) => {
    given(more, "ended");
    getBlock.mockResolvedValue(block as never);
    expect(await check()).toBe(why as never);
    expect(discord.calls).toEqual([]);
  });

  test("the Discord account that added the bot has no Manage Server any more, or left", async () => {
    discord.but({ [permission()]: () => Response.json({ permissions: "2048" }) });
    expect(await check()).toBe("access_lost");
    forgetManagers(guildId);
    discord.but({ [permission()]: () => Response.json({ code: 10007, message: "Unknown Member" }, { status: 404 }) });
    expect(await check()).toBe("access_lost");
  });

  test("nobody is known to have added the bot", async () => {
    given({ added_by_discord_user_id: null });
    expect(await check()).toBe("access_lost");
    expect(discord.calls).toEqual([]);
  });

  test.each([
    ["it doesn't know the server", 404, 10004],
    ["it doesn't let the bot in", 403, 50001],
  ])("the bot isn't in it: %s", async (_, status, code) => {
    discord.but({ [permission()]: () => Response.json({ code, message: "no" }, { status }) });
    expect(await check()).toBe("bot_gone");
  });
});

test("the owner of a server may manage it without a role that says so", async () => {
  discord.but({
    [permission()]: () => Response.json({ permissions: "0" }),
    [guild()]: () => Response.json({ id: guildId, owner_id: ME }),
  });
  expect(await check()).toBe("active");
});

test("no answer from Discord is a no for now that nobody remembers", async () => {
  discord.but({ [permission()]: () => new Response("", { status: 503 }) });
  expect(await check()).toBe("not_answering");
  expect(report).toHaveBeenCalledTimes(1);
  discord.but({ [permission()]: () => Response.json({ permissions: MANAGE_SERVER }) });
  expect(await check()).toBe("active");
});

test("Discord is asked once a minute, and again after the bot was added again", async () => {
  expect([await check(), await check()]).toEqual(["active", "active"]);
  expect(discord.asked()).toEqual([permission()]);
  discord.but({ [permission()]: () => Response.json({ permissions: "0" }) });
  expect(await check()).toBe("active");
  setSystemTime(new Date(Date.now() + 60_001));
  expect(await check()).toBe("access_lost");
  discord.but({ [permission()]: () => Response.json({ permissions: MANAGE_SERVER }) });
  expect(await check()).toBe("access_lost");
  forgetManagers(guildId);
  expect(await check()).toBe("active");
});

test("a database that doesn't answer is an error, never a no", async () => {
  getState.mockRejectedValue(new Error("statement timeout"));
  await expect(checkDiscordServer(USER, guildId)).rejects.toThrow("statement timeout");
});
