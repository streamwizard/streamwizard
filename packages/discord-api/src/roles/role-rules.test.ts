import { describe, expect, test } from "bun:test";
import { combinePermissions, DiscordPermission, hasPermission } from "./permissions";
import { roleManager, whyRoleNotAllowed, type RoleCheck, type RoleFacts, type RoleManager } from "./role-rules";

const GUILD = "1";
const role: RoleFacts = { id: "30", position: 5, managed: false, permissions: String(DiscordPermission.SendMessages | DiscordPermission.ViewChannel) };
const bot: RoleManager = { isOwner: false, canManageRoles: true, highestPosition: 10 };
const why = (check: Partial<RoleCheck> = {}) => whyRoleNotAllowed({ role, guildId: GUILD, bot, reservedRoleIds: [], ...check });
const withPermission = (permission: bigint) => ({ ...role, permissions: String(BigInt(role.permissions) | permission) });

/** Too much for any role that is given out by itself. */
const NEVER = [
  "KickMembers",
  "BanMembers",
  "Administrator",
  "ManageChannels",
  "ManageGuild",
  "ManageRoles",
  "ManageWebhooks",
  "ManageGuildExpressions",
  "ManageEvents",
  "MentionEveryone",
  "ViewAuditLog",
  "ViewCreatorMonetizationAnalytics",
] as const;
/** Fine for a role that only the channel's moderators get. */
const MODERATORS_ONLY = ["ManageMessages", "ManageThreads", "ModerateMembers", "ManageNicknames", "MoveMembers", "MuteMembers", "DeafenMembers"] as const;

describe("whyRoleNotAllowed", () => {
  test("an ordinary role below the bot's is fine, as REST gives it and as discord.js does", () => {
    expect(why()).toBeNull();
    expect(why({ role: { ...role, permissions: BigInt(role.permissions) } })).toBeNull();
  });

  test("a role that is gone, @everyone, one of an integration, or one that opens something in the bot", () => {
    expect(why({ role: null })).toBe("missing");
    expect(why({ role: { ...role, id: GUILD, position: 0 } })).toBe("everyone");
    expect(why({ role: { ...role, managed: true } })).toBe("managed");
    expect(why({ reservedRoleIds: new Set(["29", "30"]) })).toBe("reserved");
    expect(why({ reservedRoleIds: ["29", "31"] })).toBeNull();
  });

  test.each(NEVER.map((name) => [name] as const))("%s is too much, for moderators too", (name) => {
    expect(why({ role: withPermission(DiscordPermission[name]) })).toBe("powerful");
    expect(why({ role: withPermission(DiscordPermission[name]), forModerators: true })).toBe("powerful");
    expect(why({ role: { ...role, permissions: DiscordPermission[name] } })).toBe("powerful");
  });

  test.each(MODERATORS_ONLY.map((name) => [name] as const))("%s is fine for moderators and too much for others", (name) => {
    expect(why({ role: withPermission(DiscordPermission[name]) })).toBe("powerful");
    expect(why({ role: withPermission(DiscordPermission[name]), forModerators: true })).toBeNull();
  });

  test("every other permission is fine", () => {
    const refused: string[] = [...NEVER, ...MODERATORS_ONLY];
    const others = Object.entries(DiscordPermission).filter(([name]) => !refused.includes(name));
    expect(others).toHaveLength(33);
    expect(why({ role: { ...role, permissions: combinePermissions(others.map(([, bits]) => bits)) } })).toBeNull();
  });

  test("the bot needs Manage Roles and a role above this one", () => {
    expect(why({ bot: { ...bot, canManageRoles: false } })).toBe("bot_no_manage_roles");
    expect(why({ bot: { ...bot, highestPosition: 5 } })).toBe("bot_too_low");
    expect(why({ bot: { ...bot, highestPosition: 6 } })).toBeNull();
  });

  test("not knowing the bot's roles is an answer of its own, after everything that is certain", () => {
    expect(why({ bot: null })).toBe("bot_unknown");
    expect(why({ bot: null, role: { ...role, managed: true } })).toBe("managed");
  });

  test("whoever picks it needs Manage Roles and a role above it, unless they own the server", () => {
    const actor: RoleManager = { isOwner: false, canManageRoles: true, highestPosition: 6 };
    expect(why({ actor })).toBeNull();
    expect(why({ actor: { ...actor, highestPosition: 5 } })).toBe("actor_too_low");
    expect(why({ actor: { ...actor, canManageRoles: false } })).toBe("actor_no_manage_roles");
    expect(why({ actor: { isOwner: true, canManageRoles: false, highestPosition: 0 } })).toBeNull();
  });

  test("the owner can't pick a role the bot can't give, or one with too much power", () => {
    const actor: RoleManager = { isOwner: true, canManageRoles: true, highestPosition: 0 };
    expect(why({ actor, bot: { ...bot, highestPosition: 2 } })).toBe("bot_too_low");
    expect(why({ actor, role: withPermission(DiscordPermission.BanMembers) })).toBe("powerful");
  });
});

describe("roleManager", () => {
  const guild = { id: GUILD, owner_id: "100" };
  const everyone: RoleFacts = { id: GUILD, position: 0, managed: false, permissions: "0" };
  const manager: RoleFacts = { id: "31", position: 7, managed: false, permissions: String(DiscordPermission.ManageRoles) };
  const admin: RoleFacts = { id: "32", position: 3, managed: false, permissions: String(DiscordPermission.Administrator) };
  const roles = [everyone, role, manager, admin];

  test("goes by the roles somebody has", () => {
    expect(roleManager({ userId: "2", roleIds: ["30", "31"] }, guild, roles)).toEqual({ isOwner: false, canManageRoles: true, highestPosition: 7 });
    expect(roleManager({ userId: "2", roleIds: ["30"] }, guild, roles)).toEqual({ isOwner: false, canManageRoles: false, highestPosition: 5 });
    expect(roleManager({ userId: "2", roleIds: [] }, guild, roles)).toEqual({ isOwner: false, canManageRoles: false, highestPosition: 0 });
  });

  test("Administrator can manage roles, but its place in the list still counts", () => {
    expect(roleManager({ userId: "2", roleIds: ["32"] }, guild, roles)).toEqual({ isOwner: false, canManageRoles: true, highestPosition: 3 });
  });

  test("counts what @everyone may do", () => {
    const open = [{ ...everyone, permissions: String(DiscordPermission.ManageRoles) }, role];
    expect(roleManager({ userId: "2", roleIds: [] }, guild, open).canManageRoles).toBe(true);
  });

  test("knows the owner without any role", () => {
    expect(roleManager({ userId: "100", roleIds: [] }, guild, roles)).toMatchObject({ isOwner: true, canManageRoles: true });
  });
});

describe("hasPermission", () => {
  const needed = DiscordPermission.ViewChannel | DiscordPermission.SendMessages;

  test("asks for all of them, as a string or a bigint", () => {
    expect(hasPermission("3072", needed)).toBe(true);
    expect(hasPermission(DiscordPermission.ViewChannel, needed)).toBe(false);
    expect(hasPermission("0", needed)).toBe(false);
  });

  test("Administrator has everything", () => {
    expect(hasPermission(DiscordPermission.Administrator, needed)).toBe(true);
  });
});

// The values in Discord's own table of permissions.
test.each([
  ["CreateInstantInvite", "0x0000000000000001"],
  ["Administrator", "0x0000000000000008"],
  ["ManageGuild", "0x0000000000000020"],
  ["ViewChannel", "0x0000000000000400"],
  ["ManageRoles", "0x0000000010000000"],
  ["ManageEvents", "0x0000000200000000"],
  ["ManageThreads", "0x0000000400000000"],
  ["SendMessagesInThreads", "0x0000004000000000"],
  ["ModerateMembers", "0x0000010000000000"],
  ["CreateEvents", "0x0000100000000000"],
  ["SetVoiceChannelStatus", "0x0001000000000000"],
  ["PinMessages", "0x0008000000000000"],
  ["BypassSlowmode", "0x0010000000000000"],
] as const)("%s is %s", (name, value) => {
  expect(DiscordPermission[name]).toBe(BigInt(value));
});
