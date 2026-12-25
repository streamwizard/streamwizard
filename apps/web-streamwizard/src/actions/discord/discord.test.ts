import { afterAll, beforeEach, describe, expect, mock, spyOn, test } from "bun:test";
import * as sentry from "@repo/sentry";
import * as accountServers from "@repo/supabase/queries/accounts/discord-servers";
import * as alerts from "@repo/supabase/queries/discord/servers/alerts";
import * as cleanup from "@repo/supabase/queries/discord/servers/cleanup";
import * as servers from "@repo/supabase/queries/discord/servers/servers";
import * as serverSettings from "@repo/supabase/queries/discord/servers/settings";
import * as auth from "@/lib/auth";
import { findFeature } from "@/lib/discord/features";
import { permissionsToAsk } from "@/lib/discord/permissions";
import { DISCORD_RESULTS } from "@/lib/discord/results";
import { SERVER_STOPS } from "@/lib/discord/stops";
import { env } from "@/lib/env";
import * as storage from "@/lib/media/assets-storage";
import * as tracking from "@/lib/tracking/track";
import * as access from "@/server/discord/servers/access";
import { NOT_YOURS } from "@/server/discord/servers/action";
import { discordBot } from "@/server/discord/servers/bot";
import * as install from "@/server/discord/servers/install";
import { fakeCookieJar } from "../../../test/cookie-jar";
import { fakeDiscord } from "../../../test/fake-discord";

const USER = "user-1";
const GUILD = "500000000000000021";
const LEAVE = `DELETE /users/@me/guilds/${GUILD}`;
Object.assign(env, {
  NEXT_PUBLIC_BASE_URL: "https://streamwizard.test",
  DISCORD_CLIENT_ID: "500000000000000001",
  DISCORD_BOT_TOKEN: "bot-token",
  DISCORD_GUILD_ID: "500000000000000099",
});

const realCache = { ...(await import("next/cache")) };
let refreshed: unknown[][] = [];
mock.module("next/cache", () => ({ ...realCache, revalidatePath: (...args: unknown[]) => void refreshed.push(args) }));
const browser = await fakeCookieJar();
const discord = fakeDiscord();
const signedIn = spyOn(auth, "tryAuthContext");
const check = spyOn(access, "checkDiscordServer");
const getOwn = spyOn(servers, "getServerOfUser");
const getServer = spyOn(servers, "getServer");
const markRemoved = spyOn(servers, "markServerRemoved");
const getSettings = spyOn(serverSettings, "getServerSettings");
const save = spyOn(serverSettings, "updateServerSettings");
const listOwned = spyOn(accountServers, "listOwnedDiscordServers");
const deleteData = spyOn(cleanup, "deleteServerData");
const listAlerts = spyOn(alerts, "listAlertTargets");
const getStorage = spyOn(storage, "getAssetsStorage");
const whyNot = spyOn(install, "whyNotInstall");
const refresh = spyOn(discordBot, "refreshServer");
const track = spyOn(tracking, "track");
const report = spyOn(sentry, "reportError");
const spies = [signedIn, check, getOwn, getServer, markRemoved, getSettings, save, listOwned, deleteData, listAlerts, getStorage, whyNot, refresh, track, report];
afterAll(() => {
  for (const spy of spies) spy.mockRestore();
  browser.restore();
  discord.restore();
  mock.module("next/cache", () => realCache);
});

const { startDiscordInstall } = await import("./install");
const { setDiscordFeature } = await import("./features");
const { deleteDiscordServerData, removeDiscordBot } = await import("./servers");

const server = { guild_id: GUILD, user_id: USER, name: "Server", removed_at: null } as never;
const settings = (on: string[] = []) => ({ guild_id: GUILD, ...Object.fromEntries(serverSettings.DISCORD_SERVER_SWITCHES.map((name) => [`${name}_enabled`, on.includes(name)])) }) as never;
const active = (on: string[] = []) => ({ status: "active", server, settings: settings(on) }) as never;
const refused = (error: string) => ({ success: false as const, error });
let deleted: string[] = [];

beforeEach(() => {
  browser.clear();
  deleted = [];
  refreshed = [];
  for (const spy of spies) spy.mockReset();
  signedIn.mockResolvedValue({ user: { id: USER }, supabase: {}, broadcasterId: "1" } as never);
  check.mockResolvedValue(active());
  getOwn.mockResolvedValue(server);
  getServer.mockResolvedValue(server);
  markRemoved.mockResolvedValue(true);
  listOwned.mockResolvedValue([]);
  getSettings.mockResolvedValue(settings());
  save.mockImplementation(async (_, guildId, patch) => ({ ...(settings() as object), guild_id: guildId, ...patch }) as never);
  deleteData.mockImplementation(async () => (deleted.push("rows"), true));
  listAlerts.mockResolvedValue([]);
  getStorage.mockReturnValue({ deletePrefix: async (prefix: string) => void deleted.push(prefix) } as never);
  whyNot.mockResolvedValue(null);
  refresh.mockResolvedValue({ ok: true, data: { ok: true } });
  track.mockResolvedValue(undefined);
  report.mockReturnValue(undefined);
  discord.answer({ [LEAVE]: () => (deleted.push("left"), new Response(null, { status: 204 })) });
});

describe("startDiscordInstall", () => {
  const paramsOf = (answer: Awaited<ReturnType<typeof startDiscordInstall>>) => {
    if (!answer.success) throw new Error(answer.error);
    return Object.fromEntries(new URL(answer.url).searchParams);
  };

  test("lets them pick a server at Discord, with every permission and never Manage Server", async () => {
    const params = paramsOf(await startDiscordInstall({}));
    expect(params).toMatchObject({ permissions: permissionsToAsk(), integration_type: "0", scope: "bot applications.commands identify" });
    expect(params).not.toHaveProperty("guild_id");
    expect(browser.written).toHaveLength(1);
  });

  test("adds the bot again to one server only, with what the features there need", async () => {
    getSettings.mockResolvedValue(settings(["invites"]));
    expect(paramsOf(await startDiscordInstall({ guildId: GUILD, feature: "schedule" }))).toMatchObject({
      guild_id: GUILD,
      disable_guild_select: "true",
      permissions: permissionsToAsk(["invites"]),
    });
    getSettings.mockResolvedValue(settings());
    expect(paramsOf(await startDiscordInstall({ guildId: GUILD, feature: "invites" })).permissions).toBe(permissionsToAsk(["invites"]));
  });

  test("doesn't go to Discord for somebody else's server, or when the answer is known", async () => {
    getOwn.mockResolvedValue(null);
    expect(await startDiscordInstall({ guildId: GUILD })).toEqual(refused(NOT_YOURS));
    getOwn.mockResolvedValue(server);
    whyNot.mockResolvedValue("limit");
    expect(await startDiscordInstall({})).toEqual(refused(DISCORD_RESULTS.limit.text));
    expect(browser.written).toEqual([]);
    expect(report).not.toHaveBeenCalled();
  });
});

describe("setDiscordFeature", () => {
  const on = { guildId: GUILD, feature: "schedule", enabled: true } as const;

  test("saves the switch and tells the bot what just went on", async () => {
    check.mockResolvedValue(active(["alerts"]));
    save.mockResolvedValue(settings(["alerts", "schedule"]));
    expect(await setDiscordFeature(on)).toEqual({ success: true, botKnows: true });
    expect(save.mock.calls[0]!.slice(1)).toEqual([GUILD, { schedule_enabled: true }]);
    expect(refresh.mock.calls).toEqual([[GUILD, { switchedOn: ["schedule"] }]]);
    // The switch is on the overview and on its own page.
    expect(refreshed).toEqual([[`/dashboard/discord/${GUILD}`, "layout"]]);
  });

  test("off is something to hear about too, without a first pass", async () => {
    check.mockResolvedValue(active(["schedule"]));
    expect(await setDiscordFeature({ ...on, enabled: false })).toEqual({ success: true, botKnows: true });
    expect(refresh.mock.calls).toEqual([[GUILD, {}]]);
  });

  test("stays saved when the bot can't be reached, and says so", async () => {
    refresh.mockResolvedValue({ ok: false, reason: "unreachable", error: "no answer" });
    expect(await setDiscordFeature(on)).toEqual({ success: true, botKnows: false });
    expect(save).toHaveBeenCalledTimes(1);
  });

  test("changes nothing in a server that isn't theirs, or that is stopped", async () => {
    check.mockResolvedValue({ status: "not_found" });
    expect(await setDiscordFeature(on)).toEqual(refused(NOT_YOURS));
    for (const why of ["removed", "access_lost", "not_answering"] as const) {
      check.mockResolvedValue({ status: "stopped", why, server });
      expect(await setDiscordFeature(on)).toEqual(refused(SERVER_STOPS[why].text));
    }
    expect(save).not.toHaveBeenCalled();
    expect(check.mock.calls[0]).toEqual([USER, GUILD]);
  });

  test("what misses something can't go on, and says why, but can always go off", async () => {
    const { missing } = findFeature("live_role")!;
    expect(await setDiscordFeature({ ...on, feature: "live_role" })).toEqual(refused(missing!(settings())!));
    expect(save).not.toHaveBeenCalled();
    expect((await setDiscordFeature({ ...on, feature: "live_role", enabled: false })).success).toBe(true);
  });

  test("what has nothing set up on its page can't go on either", async () => {
    const alertsOn = { ...on, feature: "alerts" } as const;
    expect(await setDiscordFeature(alertsOn)).toEqual(refused(findFeature("alerts")!.whenEmpty!));
    expect(save).not.toHaveBeenCalled();
    expect(listAlerts.mock.calls.map((args) => args[1])).toEqual([GUILD]);
    listAlerts.mockResolvedValue([{ id: "a" }] as never);
    expect((await setDiscordFeature(alertsOn)).success).toBe(true);
  });

  test("a save that fails is reported, and the bot hears nothing", async () => {
    const down = new Error("connection refused");
    save.mockRejectedValue(down);
    expect(await setDiscordFeature(on)).toEqual(refused("Couldn't save that switch. Try again in a minute."));
    expect(report.mock.calls[0]!.slice(0, 2)).toEqual([down, "discord.feature"]);
    expect(refresh).not.toHaveBeenCalled();
  });
});

describe("getting rid of a server", () => {
  test("the bot leaves, whatever the state of the server is", async () => {
    expect(await removeDiscordBot({ guildId: GUILD })).toEqual({ success: true });
    expect(deleted).toEqual(["left"]);
    expect(markRemoved.mock.calls[0]![1]).toBe(GUILD);
    // Not asked whether it may start things: that check needs an invite.
    expect(check).not.toHaveBeenCalled();
  });

  test("the data goes after the bot, and its files before its rows", async () => {
    expect(await deleteDiscordServerData({ guildId: GUILD })).toEqual({ success: true });
    expect(deleted).toEqual(["left", `discord-tickets/${GUILD}/`, "rows"]);
  });

  test("a server that was added again in the meantime keeps its rows, and they hear it", async () => {
    deleteData.mockResolvedValue(false);
    expect(await deleteDiscordServerData({ guildId: GUILD })).toEqual(
      refused("The bot was added to this server again while we were deleting, so we stopped. Reload the page to see how it stands."),
    );
    expect(deleteData.mock.calls[0]!.slice(1)).toEqual([GUILD, { onlyIfGone: true }]);
    expect(report).not.toHaveBeenCalled();
  });

  test("nothing is deleted while the bot is still in, or with files that stay behind", async () => {
    discord.but({ [LEAVE]: () => new Response("", { status: 503 }) });
    expect((await deleteDiscordServerData({ guildId: GUILD })).success).toBe(false);
    expect(deleted).toEqual([]);
    expect(markRemoved).not.toHaveBeenCalled();
    discord.but({ [LEAVE]: () => new Response(null, { status: 204 }) });
    getStorage.mockReturnValue(null);
    expect((await deleteDiscordServerData({ guildId: GUILD })).success).toBe(false);
    expect(deleted).toEqual([]);
    expect(report).toHaveBeenCalledTimes(2);
  });

  test("only for a server of their own", async () => {
    getOwn.mockResolvedValue(null);
    for (const action of [removeDiscordBot, deleteDiscordServerData]) {
      expect(await action({ guildId: GUILD })).toEqual(refused(NOT_YOURS));
      expect(await action({ guildId: "not-a-server" })).toEqual(refused(NOT_YOURS));
    }
    expect(getOwn.mock.calls.map((args) => args.slice(1))).toEqual([[USER, GUILD], [USER, GUILD]]);
    expect(deleted).toEqual([]);
  });
});
