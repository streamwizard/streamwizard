import { afterAll, beforeEach, expect, mock, spyOn, test } from "bun:test";
import type { DiscordGuild, DiscordRole } from "@repo/discord-api";

// Which role staff can pick as the live, verified or join role of our own
// server: any role that the bot is able to hand out.

const GUILD = "100000000000000001";
const BOT = "300000000000000003";
const MANAGE_ROLES = String(1n << 28n);
const ADMINISTRATOR = String(1n << 3n);

let roles: DiscordRole[];
/** What Discord answers the first time, before a role was made. */
let staleRoles: DiscordRole[] | null;
let botRoleIds: string[] | null;
const env: Record<string, string | undefined> = { DISCORD_BOT_TOKEN: "test", DISCORD_GUILD_ID: GUILD };

mock.module("@/lib/env", () => ({ env }));
const { api } = await import("./api").then(({ requireDiscordContext }) => requireDiscordContext());
// Every context makes its own client, so its methods are replaced where all of them get them from.
spyOn(Object.getPrototypeOf(api.guilds) as typeof api.guilds, "listRoles").mockImplementation(async () => {
  const answer = staleRoles ?? roles;
  staleRoles = null;
  return answer;
});
spyOn(Object.getPrototypeOf(api.guilds) as typeof api.guilds, "getGuild").mockImplementation(
  async () => ({ id: GUILD, name: "StreamWizard", owner_id: "400000000000000004" }) as DiscordGuild,
);
spyOn(Object.getPrototypeOf(api.members) as typeof api.members, "getRoleIds").mockImplementation(async () => botRoleIds);
const { assertRoleAssignable, invalidateGuildRoles } = await import("./api");

const role = (id: string, position: number, overrides: Partial<DiscordRole> = {}): DiscordRole => ({
  id,
  name: `role ${id}`,
  color: 0,
  position,
  managed: false,
  hoist: false,
  mentionable: false,
  permissions: "0",
  ...overrides,
});

beforeEach(() => {
  env.DISCORD_BOT_TOKEN = "test";
  roles = [role(GUILD, 0), role("live", 1), role("bot", 5, { permissions: MANAGE_ROLES, managed: true }), role("top", 9)];
  staleRoles = null;
  botRoleIds = ["bot"];
  env.DISCORD_CLIENT_ID = BOT;
  invalidateGuildRoles();
});
afterAll(() => mock.restore());

test("a role below the bot's is fine, also one that can moderate", async () => {
  roles.push(role("mods", 4, { permissions: ADMINISTRATOR }));
  await assertRoleAssignable("live");
  await assertRoleAssignable("mods");
});

test("a role that was made a moment ago is fine", async () => {
  staleRoles = roles;
  roles = [...roles, role("new", 1)];
  await assertRoleAssignable("new");
});

test("a role above the bot's, or next to it, says what to do in Discord", async () => {
  roles.push(role("same", 5, { permissions: ADMINISTRATOR }));
  await expect(assertRoleAssignable("top")).rejects.toThrow("The bot can't give out @role top.");
  await expect(assertRoleAssignable("same")).rejects.toThrow("drag the bot's role above it");
});

test("a bot without Manage Roles is told apart from a role that is too high", async () => {
  roles[2]!.permissions = "0";
  await expect(assertRoleAssignable("live")).rejects.toThrow("needs the Manage Roles permission");
  roles[2]!.permissions = ADMINISTRATOR;
  await assertRoleAssignable("live");
});

test("everyone, a role of an integration and one that is gone can't be picked", async () => {
  for (const id of [GUILD, "bot", "gone"]) {
    await expect(assertRoleAssignable(id)).rejects.toThrow("doesn't exist in the server anymore");
  }
});

test("the token says who the bot is when DISCORD_CLIENT_ID isn't set", async () => {
  Object.assign(env, { DISCORD_BOT_TOKEN: `${Buffer.from(BOT).toString("base64")}.made.up`, DISCORD_CLIENT_ID: undefined });
  await expect(assertRoleAssignable("top")).rejects.toThrow("The bot can't give out @role top.");
  await assertRoleAssignable("live");
});

test("without the bot's own id only the role itself is checked", async () => {
  env.DISCORD_CLIENT_ID = undefined;
  await assertRoleAssignable("top");
  await expect(assertRoleAssignable("gone")).rejects.toThrow("doesn't exist");
});
