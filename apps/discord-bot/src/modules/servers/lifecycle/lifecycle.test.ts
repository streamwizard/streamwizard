import { afterEach, beforeEach, describe, expect, jest, spyOn, test } from "bun:test";
import { PermissionFlagsBits } from "discord.js";
import * as bot from "@/test/fake-bot";
import { linkServer } from "@/test/fill-server";
import { functions, outage, rowsOf, type Row } from "@/test/fake-database";

// Somebody adds the bot, kicks it, changes who may manage the server, or does
// all that while the bot is away. What is saved about it, and when the bot leaves.

const client = await bot.startBot();
const { stopExpectingLinks } = await import("./arrivals");
const { startServerChecks, stopServerChecks } = await import("./server-checks");
const { forgetServer } = await import("../sync-server");
const { leaveServer } = await import("./leave-server");
const { env } = await import("@/lib/env");
const { voiceFeature } = await import("@/lib/voice/feature");

const { discordAnswers, gateway, idsIn, joinServer, inServer, OTHER_ID, OWN_SERVER, OWNER_ID, reported, sent, servers } = bot;
const STREAMER = "90000000000000002";
const NOBODY = "90000000000000003";
const DAY = "2026-01-02T00:00:00.000Z";

const rowOf = (guildId: string): Row => rowsOf("discord_servers").find((row) => row.guild_id === guildId)!;
const hasLeft = (guildId: string) => sent.some(({ method, path }) => method === "DELETE" && path === `/users/@me/guilds/${guildId}`);
const removal = (guildId: string) => ({ id: guildId });
const noAnswer = () => Response.json({ message: "internal error", code: 0 }, { status: 500 });

const starts = spyOn(voiceFeature, "start");

beforeEach(() => {
  bot.resetBot();
  for (const id of [OWN_SERVER, STREAMER, NOBODY]) forgetServer(id);
  starts.mockReset();
  starts.mockResolvedValue(undefined);
  inServer(OWN_SERVER);
});
afterEach(async () => {
  jest.useRealTimers();
  stopExpectingLinks();
  await stopServerChecks();
});

/** Lets the time pass that the bot waits before it looks at a new server. */
async function wait(seconds: number): Promise<void> {
  jest.advanceTimersByTime(seconds * 1000);
  jest.useRealTimers();
  await bot.settle();
}

describe("the bot is added to a server", () => {
  beforeEach(() => void jest.useFakeTimers());

  test("it stays when the server was linked in the meantime, and what is on starts", async () => {
    joinServer(STREAMER);
    linkServer(STREAMER);
    await wait(30);
    expect(hasLeft(STREAMER)).toBe(false);
    expect(starts.mock.calls.map(([guild]) => guild.id)).toEqual([STREAMER]);
  });

  test("it stays in a server that is somebody's, also when nothing may start there now", async () => {
    linkServer(STREAMER, { has_plan: false });
    joinServer(STREAMER);
    await wait(30);
    expect(hasLeft(STREAMER)).toBe(false);
    expect(starts).not.toHaveBeenCalled();
  });

  test("it waits half a minute for that", async () => {
    joinServer(NOBODY);
    await wait(29);
    expect(hasLeft(NOBODY)).toBe(false);
  });

  test("it leaves when nobody linked it, and saves nothing", async () => {
    joinServer(NOBODY);
    await wait(30);
    expect(hasLeft(NOBODY)).toBe(true);
    expect(rowsOf("discord_servers")).toEqual([]);
  });

  test("it never leaves our own server", async () => {
    client.guilds.cache.delete(OWN_SERVER);
    joinServer(OWN_SERVER);
    await wait(30);
    expect(hasLeft(OWN_SERVER)).toBe(false);
  });

  test("it stays when the database can't be asked, and looks again later", async () => {
    joinServer(NOBODY);
    outage.of = (name) => name === "discord_servers";
    jest.advanceTimersByTime(30_000);
    jest.useRealTimers();
    const timers = spyOn(globalThis, "setTimeout");
    await bot.settle();
    expect(hasLeft(NOBODY)).toBe(false);
    expect(reported.map(({ area }) => area)).toEqual(["discord-bot servers: new server"]);

    const again = timers.mock.calls.find(([, ms]) => ms === 5 * 60_000)?.[0];
    timers.mockRestore();
    outage.of = null;
    again?.();
    await bot.settle();
    expect(hasLeft(NOBODY)).toBe(true);
  });

  test("a server that was removed before the half minute is over is left alone", async () => {
    joinServer(NOBODY);
    servers.delete(NOBODY);
    gateway("GUILD_DELETE", removal(NOBODY));
    await wait(30);
    expect(sent).toEqual([]);
  });
});

describe("the bot is added again to a server it was removed from", () => {
  beforeEach(() => {
    jest.useFakeTimers();
    linkServer(STREAMER, { removed_at: DAY });
    functions.link_discord_server = () => {
      rowOf(STREAMER).removed_at = null;
      return "linked";
    };
  });

  test("by the person it belongs to: it goes on as before", async () => {
    joinServer(STREAMER);
    await wait(30);
    expect(hasLeft(STREAMER)).toBe(false);
    expect(rowOf(STREAMER).removed_at).toBeNull();
    expect(starts).toHaveBeenCalledTimes(1);
  });

  test.each([
    ["that person may not manage it anymore", () => joinServer(STREAMER, { ownerId: OTHER_ID })],
    ["our staff switched the bot off there", () => (rowsOf("discord_blocked_servers").push({ guild_id: STREAMER, reason: "x" }), joinServer(STREAMER))],
    ["another account has it", () => ((functions.link_discord_server = () => "own_other_account"), joinServer(STREAMER))],
  ])("%s: the bot leaves", async (_what, join) => {
    join();
    await wait(30);
    expect(hasLeft(STREAMER)).toBe(true);
    expect(rowOf(STREAMER).removed_at).toBe(DAY);
  });

  test("when Discord doesn't say who manages it: the bot stays, and nothing changes", async () => {
    discordAnswers.with = (method, path) => (method === "GET" && path.includes("/permissions/") ? noAnswer() : null);
    joinServer(STREAMER);
    await wait(30);
    expect(hasLeft(STREAMER)).toBe(false);
    expect(rowOf(STREAMER).removed_at).toBe(DAY);
    expect(reported).toHaveLength(1);
  });
});

describe("on a developer's computer, without DISCORD_GUILD_ID", () => {
  afterEach(() => {
    env.DISCORD_GUILD_ID = OWN_SERVER;
  });

  test("the bot stays in a server no streamer added, which counts as our own", async () => {
    delete env.DISCORD_GUILD_ID;
    jest.useFakeTimers();
    joinServer(NOBODY);
    await wait(30);
    expect(hasLeft(NOBODY)).toBe(false);
    await expect(leaveServer(NOBODY)).rejects.toThrow("own server");
    expect(hasLeft(NOBODY)).toBe(false);
  });
});

describe("the bot is removed from a server", () => {
  test("it is saved", async () => {
    linkServer(STREAMER);
    inServer(STREAMER);
    gateway("GUILD_DELETE", removal(STREAMER));
    await bot.settle();
    expect(rowOf(STREAMER).removed_at).toBeString();
  });

  test("an outage at Discord isn't a removal", async () => {
    linkServer(STREAMER);
    inServer(STREAMER);
    gateway("GUILD_DELETE", { id: STREAMER, unavailable: true });
    await bot.settle();
    expect(rowOf(STREAMER).removed_at).toBeNull();
  });

  test("out of our own server: nothing is saved", async () => {
    gateway("GUILD_DELETE", removal(OWN_SERVER));
    await bot.settle();
    expect(bot.trace(OWN_SERVER)).toEqual([]);
  });
});

test("a new name and icon are saved", async () => {
  linkServer(STREAMER);
  inServer(STREAMER);
  gateway("GUILD_UPDATE", { ...bot.serverPayload(STREAMER), name: "New name", icon: "newicon" });
  await bot.settle();
  expect(rowOf(STREAMER)).toMatchObject({ name: "New name", icon_hash: "newicon" });
});

describe("whoever added the bot", () => {
  const roles = (list: string[]) => {
    servers.get(STREAMER)!.members.set(OWNER_ID, list);
    gateway("GUILD_MEMBER_UPDATE", bot.memberPayload(STREAMER, OWNER_ID));
  };
  /** Somebody else owns the server; the person who added the bot manages it by a role. */
  async function managedByRole(): Promise<void> {
    linkServer(STREAMER);
    inServer(STREAMER, { ownerId: OTHER_ID });
    roles([idsIn(STREAMER).managerRole]);
    await bot.settle();
    expect(rowOf(STREAMER).access_lost_at).toBeNull();
  }

  test("loses the role that manages the server: nothing new starts", async () => {
    await managedByRole();
    roles([]);
    await bot.settle();
    expect(rowOf(STREAMER).access_lost_at).toBeString();
  });

  test("gets it back: it goes on, and what is on starts", async () => {
    await managedByRole();
    roles([]);
    await bot.settle();
    expect(rowOf(STREAMER).access_lost_at).toBeString();
    expect(starts).not.toHaveBeenCalled();
    roles([idsIn(STREAMER).managerRole]);
    await bot.settle();
    expect(rowOf(STREAMER).access_lost_at).toBeNull();
    expect(starts).toHaveBeenCalledTimes(1);
  });

  test("leaves the server", async () => {
    await managedByRole();
    servers.get(STREAMER)!.members.delete(OWNER_ID);
    gateway("GUILD_MEMBER_REMOVE", { guild_id: STREAMER, user: { id: OWNER_ID, username: "gone", discriminator: "0" } });
    await bot.settle();
    expect(rowOf(STREAMER).access_lost_at).toBeString();
  });

  test("their role stops managing the server", async () => {
    await managedByRole();
    const { managerRole } = idsIn(STREAMER);
    servers.get(STREAMER)!.roles.set(managerRole, 0n);
    gateway("GUILD_ROLE_UPDATE", { guild_id: STREAMER, role: bot.rolePayload(managerRole, 0n) });
    await bot.settle();
    expect(rowOf(STREAMER).access_lost_at).toBeString();
  });

  test("their role is deleted", async () => {
    await managedByRole();
    const { managerRole } = idsIn(STREAMER);
    servers.get(STREAMER)!.roles.delete(managerRole);
    gateway("GUILD_ROLE_DELETE", { guild_id: STREAMER, role_id: managerRole });
    await bot.settle();
    expect(rowOf(STREAMER).access_lost_at).toBeString();
  });

  test("gives the server to somebody else", async () => {
    linkServer(STREAMER);
    inServer(STREAMER);
    servers.get(STREAMER)!.ownerId = OTHER_ID;
    gateway("GUILD_UPDATE", bot.serverPayload(STREAMER));
    await bot.settle();
    expect(rowOf(STREAMER).access_lost_at).toBeString();
  });

  test("is an administrator by a role: that counts", async () => {
    await managedByRole();
    servers.get(STREAMER)!.roles.set(idsIn(STREAMER).managerRole, PermissionFlagsBits.Administrator);
    roles([idsIn(STREAMER).managerRole]);
    await bot.settle();
    expect(rowOf(STREAMER).access_lost_at).toBeNull();
  });

  test("somebody else changes: Discord isn't asked anything", async () => {
    linkServer(STREAMER);
    inServer(STREAMER);
    const asked: string[] = [];
    discordAnswers.with = (_method, path) => (asked.push(path), null);
    gateway("GUILD_MEMBER_UPDATE", bot.memberPayload(STREAMER, OTHER_ID, { nick: "x" }));
    await bot.settle();
    expect(asked).toEqual([]);
  });

  test("Discord doesn't say: nothing changes, and it is reported", async () => {
    await managedByRole();
    discordAnswers.with = (method, path) => (method === "GET" && path.includes("/permissions/") ? noAnswer() : null);
    roles([]);
    await bot.settle();
    expect(rowOf(STREAMER).access_lost_at).toBeNull();
    expect(reported).toHaveLength(1);
  });
});

describe("the check when the bot starts, and every hour", () => {
  async function check(): Promise<void> {
    startServerChecks(client);
    await bot.settle();
  }

  test("a server the bot isn't in anymore is saved as removed", async () => {
    linkServer(STREAMER);
    await check();
    expect(rowOf(STREAMER).removed_at).toBeString();
  });

  test("a new name is saved, a manager who lost access too, and what is on starts once", async () => {
    linkServer(STREAMER);
    inServer(STREAMER, { name: "New name" });
    await check();
    await stopServerChecks();
    await check();
    expect(rowOf(STREAMER)).toMatchObject({ name: "New name", access_lost_at: null, removed_at: null });
    expect(starts).toHaveBeenCalledTimes(1);

    await stopServerChecks();
    servers.get(STREAMER)!.ownerId = OTHER_ID;
    await check();
    expect(rowOf(STREAMER).access_lost_at).toBeString();
  });

  test("an account that is deleted at Discord may not manage anything, without asking", async () => {
    linkServer(STREAMER, { added_by_discord_user_id: null });
    inServer(STREAMER);
    await check();
    expect(rowOf(STREAMER).access_lost_at).toBeString();
  });

  test("a first pass that fails is reported and done again with the next check", async () => {
    linkServer(STREAMER);
    inServer(STREAMER);
    starts.mockRejectedValueOnce(new Error("no answer"));
    await check();
    expect(reported.map(({ area }) => area)).toEqual(["discord-bot servers: start voice"]);
    await stopServerChecks();
    await check();
    expect(starts).toHaveBeenCalledTimes(2);
  });

  test.each([
    ["Discord doesn't give its list", () => (discordAnswers.with = (_method, path) => (path.startsWith("/users/@me/guilds") ? noAnswer() : null))],
    ["our own server isn't on the list", () => void servers.delete(OWN_SERVER)],
    ["the database doesn't answer", () => (outage.of = (name) => name === "discord_servers")],
  ])("%s: nothing changes, and it is reported", async (_what, breakIt) => {
    linkServer(STREAMER);
    breakIt();
    await check();
    expect(rowOf(STREAMER).removed_at).toBeNull();
    expect(bot.trace(STREAMER)).toEqual([]);
    expect(reported.map(({ area }) => area)).toEqual(["discord-bot servers: checks"]);
  });

  test("the second page of the list fails: nothing changes", async () => {
    linkServer("99999999999999999");
    for (let n = 0; n < 200; n++) bot.makeServer(`910000000000${String(n).padStart(5, "0")}`);
    let pages = 0;
    discordAnswers.with = (_method, path) => (path.startsWith("/users/@me/guilds") && ++pages > 1 ? noAnswer() : null);
    await check();
    expect(pages).toBeGreaterThan(1);
    expect(rowOf("99999999999999999").removed_at).toBeNull();
  });

  test("it reads every page of the list", async () => {
    for (let n = 0; n < 200; n++) bot.makeServer(`910000000000${String(n).padStart(5, "0")}`);
    linkServer("99999999999999999");
    bot.makeServer("99999999999999999");
    await check();
    expect(rowOf("99999999999999999").removed_at).toBeNull();
  });

  test("it never leaves a server, not even one nobody linked", async () => {
    inServer(NOBODY);
    linkServer(STREAMER, { removed_at: DAY });
    inServer(STREAMER, { ownerId: OTHER_ID });
    await check();
    expect(sent).toEqual([]);
  });

  test("a server without its data at Discord is left alone", async () => {
    linkServer(STREAMER);
    inServer(STREAMER, { name: "New name" });
    client.guilds.cache.get(STREAMER)!.available = false;
    await check();
    expect(rowOf(STREAMER)).toMatchObject({ name: "Server 2", removed_at: null, access_lost_at: null });
  });

  test("one server that can't be checked doesn't stop the next", async () => {
    linkServer(STREAMER);
    inServer(STREAMER);
    linkServer(NOBODY);
    inServer(NOBODY, { ownerId: OTHER_ID });
    discordAnswers.with = (method, path) => (method === "GET" && path.startsWith(`/guilds/${STREAMER}/permissions`) ? noAnswer() : null);
    await check();
    expect(rowOf(STREAMER).access_lost_at).toBeNull();
    expect(rowOf(NOBODY).access_lost_at).toBeString();
  });
});
