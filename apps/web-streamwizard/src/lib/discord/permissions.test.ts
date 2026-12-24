import { describe, expect, test } from "bun:test";
import { combinePermissions, DiscordPermission, hasPermission } from "@repo/discord-api/permissions";
import { DISCORD_FEATURES } from "./features";
import { missingPermissions, permissionsToAsk } from "./permissions";

describe("the permissions the bot asks for", () => {
  test("are enough for every feature a streamer can switch on", () => {
    for (const { key } of DISCORD_FEATURES) expect([key, missingPermissions(key, permissionsToAsk([key]))]).toEqual([key, []]);
  });

  test("never hold the ones that hand over a server", () => {
    const asked = permissionsToAsk();
    for (const name of ["Administrator", "ManageGuild", "KickMembers", "BanMembers", "ManageWebhooks", "ModerateMembers"] as const) {
      expect([name, hasPermission(asked, DiscordPermission[name])]).toEqual([name, false]);
    }
  });

  test("hold Manage Server only for a server that uses the invite tracker, next to all the others", () => {
    const more = permissionsToAsk(["schedule", "invites"]);
    expect(BigInt(more)).toBe(combinePermissions([permissionsToAsk(), DiscordPermission.ManageGuild]));
    expect(permissionsToAsk(["schedule"])).toBe(permissionsToAsk());
  });

  test("go to Discord as one whole number, also past 32 bits", () => {
    expect(permissionsToAsk()).toMatch(/^\d+$/);
    expect(hasPermission(permissionsToAsk(), DiscordPermission.CreateEvents)).toBe(true);
    expect(hasPermission(permissionsToAsk(), DiscordPermission.PinMessages)).toBe(true);
  });
});

test("a missing permission is named the way Discord names it, and an administrator misses nothing", () => {
  const without = BigInt(permissionsToAsk()) ^ DiscordPermission.CreateEvents ^ DiscordPermission.ManageRoles;
  expect(missingPermissions("schedule", without)).toEqual(["Create Events"]);
  expect(missingPermissions("live_role", without)).toEqual(["Manage Roles"]);
  expect(missingPermissions("alerts", without)).toEqual([]);
  expect(missingPermissions("invites", permissionsToAsk())).toEqual(["Manage Server"]);
  expect(missingPermissions("voice", DiscordPermission.Administrator)).toEqual([]);
});
