import { afterEach, describe, expect, mock, spyOn, test } from "bun:test";
import { createServerLeaver, DiscordErrorCode, type ServerLeaverOptions } from "../index";
import { fakeDiscord } from "../test/fake-discord";

const discord = fakeDiscord();
afterEach(() => mock.restore());
const role = (discordUserId: string, roleId = "9") => ({ discordUserId, roleId });
const asked = () => discord.seen.map(({ method, path }) => `${method} ${path}`);
const takes = (userId: string, roleId = "9") => `DELETE /guilds/1/members/${userId}/roles/${roleId}`;
const LEAVES = "DELETE /users/@me/guilds/1";
const leaver = (options: Partial<ServerLeaverOptions> = {}) => createServerLeaver({ ownGuildId: "own", markRoles: async () => {}, ...options });

test("takes the roles off and then leaves", async () => {
  for (let i = 0; i < 3; i++) discord.answer(204);
  await leaver()({ guildId: "1", givenRoles: [role("2"), role("3")] });
  expect(asked()).toEqual([takes("2"), takes("3"), LEAVES]);
  expect(discord.seen[0]?.headers.get("X-Audit-Log-Reason")).toContain("leaving");
});

test("every role is marked before it is taken off, and stays when that fails", async () => {
  const marked: unknown[] = [];
  const markRoles = async (change: unknown) => {
    marked.push([change, discord.seen.length]);
    if (marked.length === 2) throw new Error("the database is away");
  };
  discord.answer(204);
  const leave = leaver({ markRoles });
  const server = { guildId: "1", givenRoles: [role("2"), role("3")] };
  await expect(leave(server)).rejects.toThrow("the database is away");
  expect(marked).toEqual([
    [{ guildId: "1", discordUserId: "2", roleIds: ["9"] }, 0],
    [{ guildId: "1", discordUserId: "3", roleIds: ["9"] }, 1],
  ]);
  expect(asked()).toEqual([takes("2")]);

  discord.answer(204);
  discord.answer(204);
  await leave(server);
  expect(asked()).toEqual([takes("2"), takes("3"), LEAVES]);
});

test("asks nothing about StreamWizard's own server", async () => {
  await expect(leaver({ ownGuildId: "1" })({ guildId: "1", givenRoles: [role("2")] })).rejects.toThrow("own server");
  expect(discord.seen).toHaveLength(0);
});

test("a server the bot isn't in is done", async () => {
  discord.refuse(404, DiscordErrorCode.UnknownGuild);
  discord.refuse(404, DiscordErrorCode.UnknownGuild);
  await leaver()({ guildId: "1", givenRoles: [role("2")] });
  expect(asked()).toEqual([takes("2"), LEAVES]);
});

describe("a role that can't be taken off doesn't keep the bot in", () => {
  test("somebody who left and a Discord that doesn't answer", async () => {
    discord.refuse(404, DiscordErrorCode.UnknownMember);
    discord.breakDown(new Error("no network"));
    discord.answer(204);
    discord.answer(204);
    await leaver()({ guildId: "1", givenRoles: [role("2"), role("3"), role("4")] });
    expect(asked()).toEqual([takes("2"), takes("3"), takes("4"), LEAVES]);
  });

  test("a role above the bot is asked for once, and other roles still go", async () => {
    discord.refuse(403, DiscordErrorCode.MissingPermissions);
    discord.answer(204);
    discord.answer(204);
    await leaver()({ guildId: "1", givenRoles: [role("2"), role("3"), role("4", "8")] });
    expect(asked()).toEqual([takes("2"), takes("4", "8"), LEAVES]);
  });
});

test("waits out a short rate limit and takes the same role again", async () => {
  discord.answer(429, { retry_after: 0.01 });
  discord.answer(204);
  discord.answer(204);
  await leaver()({ guildId: "1", givenRoles: [role("2")] });
  expect(asked()).toEqual([takes("2"), takes("2"), LEAVES]);
});

test("a rate limit longer than the time that is left ends the roles, not the leaving", async () => {
  discord.answer(429, { retry_after: 60 });
  discord.answer(204);
  const startedAt = performance.now();
  await leaver()({ guildId: "1", givenRoles: [role("2"), role("3")] });
  expect(asked()).toEqual([takes("2"), LEAVES]);
  expect(performance.now() - startedAt).toBeLessThan(5_000);
});

test("doesn't wait for a request that is still out when the time is up", async () => {
  const answering = globalThis.fetch;
  globalThis.fetch = ((url: string, init?: RequestInit) =>
    url.includes("/roles/") ? new Promise<Response>(() => {}) : answering(url, init)) as typeof fetch;
  discord.answer(204);
  await leaver({ rolesBudgetMs: 20 })({ guildId: "1", givenRoles: [role("2"), role("3")] });
  expect(asked()).toEqual([LEAVES]);
});

test("the 20 seconds for roles are shared by every server of one leaver", async () => {
  let clock = 0;
  spyOn(performance, "now").mockImplementation(() => clock);
  const answering = globalThis.fetch;
  globalThis.fetch = ((url: string, init?: RequestInit) => {
    if (url.includes("/roles/")) clock += 15_000;
    return answering(url, init);
  }) as typeof fetch;
  for (let i = 0; i < 4; i++) discord.answer(204);

  const leave = leaver();
  await leave({ guildId: "1", givenRoles: [role("2"), role("3"), role("4")] });
  await leave({ guildId: "5", givenRoles: [role("6")] });
  expect(asked()).toEqual([takes("2"), takes("3"), LEAVES, "DELETE /users/@me/guilds/5"]);
});

test("throws when leaving fails, and a second try doesn't take the same roles again", async () => {
  const leave = leaver();
  const server = { guildId: "1", givenRoles: [role("2")] };
  discord.answer(204);
  discord.answer(503, "busy");
  await expect(leave(server)).rejects.toMatchObject({ kind: "unavailable" });
  discord.answer(204);
  await leave(server);
  expect(asked()).toEqual([takes("2"), LEAVES, LEAVES]);
});
