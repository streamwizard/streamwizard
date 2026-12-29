import { describe, expect, test } from "bun:test";
import { DiscordPermission, hasPermission } from "@repo/discord-api/permissions";
import { DISCORD_FEATURES } from "./features";
import { BOT_PERMISSIONS, isAdministrator, missingPermissions, PERMISSIONS_TO_ASK } from "./permissions";

const ADMINISTRATOR = DiscordPermission.Administrator;
/** What is left when somebody unticks Administrator at Discord. */
const UNTICKED = BigInt(PERMISSIONS_TO_ASK) ^ ADMINISTRATOR;

describe("the permissions the bot asks for", () => {
  test("make it an administrator", () => {
    expect(isAdministrator(PERMISSIONS_TO_ASK)).toBe(true);
    expect(isAdministrator(UNTICKED)).toBe(false);
  });

  test("are enough for every feature a streamer can switch on, also when Administrator is unticked", () => {
    for (const { key } of DISCORD_FEATURES) expect([key, missingPermissions(key, UNTICKED)]).toEqual([key, []]);
  });

  test("hold nothing by name that the bot doesn't use", () => {
    let used = BigInt(0);
    for (const name of Object.keys(BOT_PERMISSIONS)) used |= DiscordPermission[name as keyof typeof BOT_PERMISSIONS];
    expect(UNTICKED).toBe(used);
    for (const name of ["KickMembers", "BanMembers", "ManageWebhooks", "ModerateMembers"] as const) {
      expect([name, hasPermission(UNTICKED, DiscordPermission[name])]).toEqual([name, false]);
    }
  });

  test("go to Discord as one whole number, also past 32 bits", () => {
    expect(PERMISSIONS_TO_ASK).toMatch(/^\d+$/);
    expect(hasPermission(UNTICKED, DiscordPermission.CreateEvents)).toBe(true);
    expect(hasPermission(UNTICKED, DiscordPermission.PinMessages)).toBe(true);
  });
});

test("a missing permission is named the way Discord names it, and an administrator misses nothing", () => {
  const without = UNTICKED ^ DiscordPermission.CreateEvents ^ DiscordPermission.ManageRoles ^ DiscordPermission.ManageGuild;
  expect(missingPermissions("schedule", without)).toEqual(["Create Events"]);
  expect(missingPermissions("live_role", without)).toEqual(["Manage Roles"]);
  expect(missingPermissions("invites", without)).toEqual(["Manage Server"]);
  expect(missingPermissions("alerts", without)).toEqual([]);
  expect(missingPermissions("voice", ADMINISTRATOR)).toEqual([]);
});
