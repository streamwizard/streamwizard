import { afterAll, beforeEach, describe, expect, spyOn, test } from "bun:test";
import * as sentry from "@repo/sentry";
import * as accountServers from "@repo/supabase/queries/accounts/discord-servers";
import * as cleanup from "@repo/supabase/queries/discord/servers/cleanup";
import * as limits from "@repo/supabase/queries/discord/servers/limits";
import * as roleMarks from "@repo/supabase/queries/discord/servers/role-marks";
import * as servers from "@repo/supabase/queries/discord/servers/servers";
import * as subscriptions from "@repo/supabase/queries/subscriptions/subscriptions";
import * as auth from "@/lib/auth";
import { env } from "@/lib/env";
import * as storage from "@/lib/media/assets-storage";
import { discordBot } from "@/server/discord/servers/bot";
import { startInstall } from "@/server/discord/servers/install";
import { fakeCookieJar } from "../../../../../../../test/cookie-jar";
import { fakeDiscord } from "../../../../../../../test/fake-discord";

// The whole way back from Discord: this route, the checks, the token and the
// link. Discord and the database answer what each test says.

const GUILD = "500000000000000021";
const HINT = "500000000000000022";
const OWN_SERVER = "500000000000000099";
const ME = "500000000000000011";
const USER = "user-1";
Object.assign(env, {
  NEXT_PUBLIC_BASE_URL: "https://streamwizard.test",
  NODE_ENV: "production",
  DISCORD_CLIENT_ID: "500000000000000001",
  DISCORD_CLIENT_SECRET: "secret",
  DISCORD_BOT_TOKEN: "bot-token",
  DISCORD_GUILD_ID: OWN_SERVER,
});

const browser = await fakeCookieJar();
const discord = fakeDiscord();
const LEAVE = `DELETE /users/@me/guilds/${GUILD}`;

/** What happened, in the order it happened. */
let steps: string[] = [];
const signedIn = spyOn(auth, "tryAuthContext");
const invited = spyOn(subscriptions, "checkProductAccess");
const planLimits = spyOn(limits, "getDiscordLimitsForUser");
const used = spyOn(limits, "countLimitUsage");
const getServer = spyOn(servers, "getServer");
const getBlock = spyOn(servers, "getServerBlock");
const getState = spyOn(servers, "getServerState");
const link = spyOn(servers, "linkServer");
const markRemoved = spyOn(servers, "markServerRemoved");
const markRoles = spyOn(roleMarks, "markRoleChanges");
const deleteData = spyOn(cleanup, "deleteServerData");
const listOwned = spyOn(accountServers, "listOwnedDiscordServers");
const getStorage = spyOn(storage, "getAssetsStorage");
const refresh = spyOn(discordBot, "refreshServer");
const report = spyOn(sentry, "reportError");
const spies = [signedIn, invited, planLimits, used, getServer, getBlock, getState, link, markRemoved, markRoles, deleteData, listOwned, getStorage, refresh, report];
afterAll(() => {
  for (const spy of spies) spy.mockRestore();
  browser.restore();
  discord.restore();
});

const { GET } = await import("./route");

const row = (guildId: string, userId: string, more: object = {}) =>
  ({ guild_id: guildId, user_id: userId, name: "Server", removed_at: null, access_lost_at: null, ...more }) as never;

beforeEach(() => {
  steps = [];
  browser.clear();
  for (const spy of spies) spy.mockReset();
  signedIn.mockResolvedValue({ user: { id: USER }, supabase: {} } as never);
  invited.mockResolvedValue(true);
  planLimits.mockResolvedValue({ max_servers: 3 } as never);
  used.mockResolvedValue(0);
  getServer.mockResolvedValue(null);
  getBlock.mockResolvedValue(null);
  getState.mockResolvedValue(null);
  link.mockImplementation(async (_, _server, { filesDeleted } = {}) => {
    steps.push(filesDeleted ? "link without its files" : "link");
    return "linked";
  });
  markRemoved.mockResolvedValue(true);
  markRoles.mockResolvedValue(undefined);
  deleteData.mockImplementation(async () => {
    steps.push("delete rows");
    return true;
  });
  listOwned.mockResolvedValue([]);
  getStorage.mockReturnValue({
    deletePrefix: async (prefix: string) => {
      steps.push(`delete files ${prefix}`);
      return 0;
    },
  } as never);
  refresh.mockResolvedValue({ ok: true, data: { ok: true } });
  report.mockReturnValue(undefined);
  discord.answer({
    "POST /oauth2/token": () =>
      Response.json({ access_token: "token", token_type: "Bearer", scope: "identify", guild: { id: GUILD, name: "My server", icon: null } }),
    "POST /oauth2/token/revoke": () => Response.json({}),
    "GET /users/@me": () => Response.json({ id: ME }),
    [LEAVE]: () => new Response(null, { status: 204 }),
  });
});

/** Goes to Discord and comes back with a yes, or with what the test says. Gives where the browser ends up. */
async function comeBack(answer: Record<string, string> = {}, from: Parameters<typeof startInstall>[1] = {}): Promise<string> {
  const state = new URL(await startInstall(USER, from)).searchParams.get("state")!;
  const query: Record<string, string> = answer.error ? {} : { code: "code", guild_id: HINT, permissions: "8" };
  const url = `http://10.0.0.5:3000/auth/callback/discord/install?${new URLSearchParams({ state, iss: "https://discord.com", ...query, ...answer })}`;
  const location = new URL((await GET(new Request(url))).headers.get("location")!);
  expect(location.origin).toBe("https://streamwizard.test");
  return location.pathname + location.search;
}

describe("a server that may be added", () => {
  test("goes to the account, by what Discord's token says and not by the address", async () => {
    expect(await comeBack()).toBe(`/dashboard/discord/${GUILD}?result=added`);
    expect(link.mock.calls.map((args) => args[1])).toEqual([
      { guildId: GUILD, userId: USER, name: "My server", iconHash: null, addedByDiscordUserId: ME },
    ]);
    expect(refresh.mock.calls).toEqual([[GUILD]]);
    expect(discord.asked()).toEqual(["POST /oauth2/token", "GET /users/@me", "POST /oauth2/token/revoke"]);
  });

  test("says so when it was theirs already, and then a full plan is no reason to refuse", async () => {
    used.mockResolvedValue(3);
    getServer.mockImplementation(async (_, guildId) => row(guildId, USER));
    expect(await comeBack()).toBe(`/dashboard/discord/${GUILD}?result=updated`);
  });

  test("is added also when the bot can't be reached", async () => {
    refresh.mockResolvedValue({ ok: false, reason: "unreachable", error: "no answer" });
    expect(await comeBack()).toBe(`/dashboard/discord/${GUILD}?result=added`);
  });

  test("that another account had first loses that account's files, and then its rows in the link itself", async () => {
    link.mockImplementationOnce(async () => {
      steps.push("link");
      return "needs_cleanup";
    });
    expect(await comeBack()).toBe(`/dashboard/discord/${GUILD}?result=added`);
    expect(steps).toEqual(["link", `delete files discord-tickets/${GUILD}/`, "link without its files"]);
    // The link knows which roles the bot still has to take off. Deleted rows don't.
    expect(deleteData).not.toHaveBeenCalled();
  });

  test("stays with an account that got its access back in the meantime", async () => {
    link.mockResolvedValueOnce("needs_cleanup").mockResolvedValueOnce("own_other_account");
    getState.mockResolvedValue({ state: "active" } as never);
    expect(await comeBack()).toBe("/dashboard/discord?result=taken");
    expect(discord.asked()).not.toContain(LEAVE);
  });

  test("goes to nobody when the earlier account's files can't be deleted", async () => {
    link.mockResolvedValue("needs_cleanup");
    getStorage.mockReturnValue(null);
    expect(await comeBack()).toBe("/dashboard/discord?result=failed");
    expect(link).toHaveBeenCalledTimes(1);
    expect(discord.asked()).toContain(LEAVE);
  });
});

describe("a visit that started at one of their servers", () => {
  const from = { guildId: GUILD, feature: "invites" } as const;

  test("ends on the page of the feature it was for", async () => {
    getServer.mockImplementation(async (_, guildId) => row(guildId, USER));
    expect(await comeBack({}, from)).toBe(`/dashboard/discord/${GUILD}/invites?result=updated`);
    expect(await comeBack({}, { guildId: GUILD })).toBe(`/dashboard/discord/${GUILD}?result=updated`);
    // Discord says it became another server, and the page of the feature is about this one.
    expect(await comeBack({}, { ...from, guildId: HINT })).toBe(`/dashboard/discord/${GUILD}?result=updated`);
  });

  test("ends there too when nothing came of it", async () => {
    expect(await comeBack({ error: "access_denied" }, from)).toBe(`/dashboard/discord/${GUILD}/invites?result=cancelled`);
    expect(await comeBack({ error: "server_error" }, from)).toBe(`/dashboard/discord/${GUILD}/invites?result=refused`);
    discord.but({ "POST /oauth2/token": () => new Error("connection reset") });
    expect(await comeBack({}, from)).toBe(`/dashboard/discord/${GUILD}/invites?result=unreachable`);
  });

  test("ends at their servers when this one isn't theirs any more, or the answer isn't from this visit", async () => {
    getServer.mockResolvedValue(row(HINT, "user-2"));
    expect(await comeBack({}, from)).toBe("/dashboard/discord?result=taken");
    expect(await comeBack({ state: "made-up" }, from)).toBe("/dashboard/discord?result=expired");
  });
});

describe("a no before the code is used, so the bot never joins", () => {
  test.each([
    ["not_invited", () => void invited.mockResolvedValue(false)],
    ["limit", () => void used.mockResolvedValue(3)],
    ["blocked", () => void getBlock.mockResolvedValue({ guild_id: HINT } as never)],
    ["taken", () => void getServer.mockResolvedValue(row(HINT, "user-2"))],
    // Their own earlier server counts again, so it needs room.
    ["limit", () => (used.mockResolvedValue(3), void getServer.mockResolvedValue(row(HINT, USER, { removed_at: "2026-12-01" })))],
    ["failed", () => void invited.mockRejectedValue(new Error("statement timeout"))],
  ])("%s", async (result, given) => {
    given();
    expect(await comeBack()).toBe(`/dashboard/discord?result=${result}`);
    expect(discord.asked()).toEqual([]);
    expect(link).not.toHaveBeenCalled();
  });

  test("our own server", async () => {
    expect(await comeBack({ guild_id: OWN_SERVER })).toBe("/dashboard/discord?result=own_server");
    expect(discord.asked()).toEqual([]);
  });

  test("cancelled at Discord, an error of Discord's, and a visit nobody started", async () => {
    expect(await comeBack({ error: "access_denied" })).toBe("/dashboard/discord?result=cancelled");
    expect(await comeBack({ error: "server_error" })).toBe("/dashboard/discord?result=refused");
    expect(await comeBack({ state: "made-up" })).toBe("/dashboard/discord?result=expired");
    expect(discord.asked()).toEqual([]);
  });

  test("signed out goes to the login page and comes back to a page that explains it", async () => {
    signedIn.mockResolvedValue(null);
    expect(await comeBack()).toBe(`/login?next=${encodeURIComponent("/dashboard/discord?result=expired")}`);
    expect(discord.asked()).toEqual([]);
  });
});

describe("a no after Discord added the bot", () => {
  const limitError = { code: "23514", message: "discord limit reached: max_servers", details: "3" };

  test.each([
    ["blocked", () => void link.mockResolvedValue("blocked")],
    ["limit", () => void link.mockRejectedValue(limitError)],
    ["failed", () => void link.mockRejectedValue(new Error("connection refused"))],
    ["unreachable", () => discord.but({ "GET /users/@me": () => new Response("", { status: 500 }) })],
  ])("%s: the bot leaves again", async (result, given) => {
    given();
    expect(await comeBack()).toBe(`/dashboard/discord?result=${result}`);
    expect(discord.asked().filter((call) => call === LEAVE)).toHaveLength(1);
    expect(discord.asked().at(-1)).toBe("POST /oauth2/token/revoke");
    expect(refresh).not.toHaveBeenCalled();
  });

  test("the bot stays where it works for another account", async () => {
    link.mockResolvedValue("own_other_account");
    getState.mockResolvedValue({ state: "active" } as never);
    expect(await comeBack()).toBe("/dashboard/discord?result=taken");
    expect(discord.asked()).not.toContain(LEAVE);
  });

  test("the bot leaves a server that ended for another account, with the roles it gave", async () => {
    const role = { discordUserId: "500000000000000031", roleId: "500000000000000041" };
    link.mockResolvedValue("own_other_account");
    getState.mockResolvedValue({ state: "ended" } as never);
    getServer.mockImplementation(async (_, guildId) => (guildId === GUILD ? row(GUILD, "user-2") : null));
    listOwned.mockResolvedValue([{ guildId: GUILD, botIsIn: true, givenRoles: [role] }]);
    const takeRole = `DELETE /guilds/${GUILD}/members/${role.discordUserId}/roles/${role.roleId}`;
    discord.but({ [takeRole]: () => new Response(null, { status: 204 }) });
    expect(await comeBack()).toBe("/dashboard/discord?result=taken");
    expect(discord.asked().filter((call) => call.startsWith("DELETE"))).toEqual([takeRole, LEAVE]);
    expect(markRemoved.mock.calls[0]![1]).toBe(GUILD);
  });

  test("the bot stays when nobody knows whether somebody uses it there", async () => {
    link.mockRejectedValue(new Error("connection refused"));
    getState.mockRejectedValue(new Error("connection refused"));
    expect(await comeBack()).toBe("/dashboard/discord?result=failed");
    expect(discord.asked()).not.toContain(LEAVE);
  });

  test("the bot never leaves our own server, and nobody gets it", async () => {
    discord.but({
      "POST /oauth2/token": () =>
        Response.json({ access_token: "token", token_type: "Bearer", scope: "identify", guild: { id: OWN_SERVER, name: "StreamWizard", icon: null } }),
    });
    expect(await comeBack()).toBe("/dashboard/discord?result=own_server");
    expect(link).not.toHaveBeenCalled();
    expect(discord.asked().filter((call) => call.startsWith("DELETE"))).toEqual([]);
  });

  test("a code Discord doesn't take, no answer, and a token without a server save nothing", async () => {
    discord.but({ "POST /oauth2/token": () => Response.json({ error: "invalid_grant" }, { status: 400 }) });
    expect(await comeBack()).toBe("/dashboard/discord?result=refused");
    discord.but({ "POST /oauth2/token": () => new Error("connection reset") });
    expect(await comeBack()).toBe("/dashboard/discord?result=unreachable");
    discord.but({ "POST /oauth2/token": () => Response.json({ access_token: "token", token_type: "Bearer", scope: "identify" }) });
    expect(await comeBack()).toBe("/dashboard/discord?result=refused");
    expect(discord.asked().at(-1)).toBe("POST /oauth2/token/revoke");
    expect(link).not.toHaveBeenCalled();
  });
});
