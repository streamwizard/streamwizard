import { describe, expect, test } from "bun:test";
import { DiscordApi, DiscordErrorCode, DiscordMemberNotFoundError, DiscordUnknownGuildError } from "../index";
import { fakeDiscord } from "../test/fake-discord";

const discord = fakeDiscord();
const { members } = new DiscordApi({ guildId: "1" });

describe("roles", () => {
  test("are given and taken one at a time, with the reason for the audit log", async () => {
    discord.answer(204);
    await members.assignRole("2", "3", "Subscriber");
    expect(discord.last()).toMatchObject({ method: "PUT", path: "/guilds/1/members/2/roles/3", body: undefined });
    expect(discord.last().headers.get("x-audit-log-reason")).toBe("Subscriber");
    discord.answer(204);
    await members.removeRole("2", "3", "No longer a subscriber");
    expect(discord.last()).toMatchObject({ method: "DELETE", path: "/guilds/1/members/2/roles/3" });
    expect(discord.last().headers.get("x-audit-log-reason")).toBe("No%20longer%20a%20subscriber");
  });

  test("of a member are read as ids, null for somebody who isn't one", async () => {
    discord.answer(200, { roles: ["3", "8"] });
    expect(await members.getRoleIds("2")).toEqual(["3", "8"]);
    expect(discord.last()).toMatchObject({ method: "GET", path: "/guilds/1/members/2" });
    discord.refuse(404, DiscordErrorCode.UnknownMember);
    expect(await members.getRoleIds("2")).toBeNull();
    discord.refuse(404, DiscordErrorCode.UnknownGuild);
    await expect(members.getRoleIds("2")).rejects.toBeInstanceOf(DiscordUnknownGuildError);
  });

  test("that are missing from the answer don't make somebody a stranger", async () => {
    discord.answer(200, {});
    await expect(members.getRoleIds("2")).rejects.toMatchObject({ kind: "unavailable" });
  });
});

test("a member's permissions come as Discord worked them out", async () => {
  discord.answer(200, { permissions: "268435456" });
  expect(await members.getPermissions("2")).toBe("268435456");
  expect(discord.last()).toMatchObject({ method: "GET", path: "/guilds/1/permissions/member/2" });
  discord.refuse(404, DiscordErrorCode.UnknownMember);
  await expect(members.getPermissions("2")).rejects.toBeInstanceOf(DiscordMemberNotFoundError);
});

describe("bans", () => {
  test("a ban deletes messages of 7 days at most, and none when not asked", async () => {
    discord.answer(204);
    await members.ban("2", { reason: "Spam", deleteMessageSeconds: 9_999_999 });
    expect(discord.last()).toMatchObject({ method: "PUT", path: "/guilds/1/bans/2", body: { delete_message_seconds: 604_800 } });
    expect(discord.last().headers.get("x-audit-log-reason")).toBe("Spam");
    discord.answer(204);
    await members.ban("2");
    expect(discord.last().body).toEqual({});
  });

  test("somebody is banned, isn't, or Discord couldn't say", async () => {
    discord.answer(200, { reason: null, user: { id: "2" } });
    expect(await members.isBanned("2")).toBe(true);
    discord.refuse(404, DiscordErrorCode.UnknownBan);
    expect(await members.isBanned("2")).toBe(false);
    discord.refuse(404, DiscordErrorCode.UnknownGuild);
    await expect(members.isBanned("2")).rejects.toBeInstanceOf(DiscordUnknownGuildError);
  });

  test("lifting a ban that isn't there is done", async () => {
    discord.refuse(404, DiscordErrorCode.UnknownBan);
    await expect(members.unban("2")).resolves.toBeUndefined();
    expect(discord.last()).toMatchObject({ method: "DELETE", path: "/guilds/1/bans/2" });
    discord.refuse(403, DiscordErrorCode.MissingPermissions);
    await expect(members.unban("2")).rejects.toMatchObject({ kind: "not_allowed" });
  });
});
