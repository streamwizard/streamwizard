import { describe, expect, test } from "bun:test";
import { DiscordApi, DiscordChannelType, DiscordErrorCode, DiscordUnknownGuildError } from "../index";
import { fakeDiscord } from "../test/fake-discord";

const discord = fakeDiscord();
const { guilds } = new DiscordApi({ guildId: "1" });

describe("getMember", () => {
  test("gives the member with their roles", async () => {
    const member = { nick: null, avatar: null, user: { id: "2" }, roles: ["3"], joined_at: "2026-01-01T00:00:00Z" };
    discord.answer(200, member);
    expect(await guilds.getMember("2")).toMatchObject(member);
    expect(discord.last()).toMatchObject({ method: "GET", path: "/guilds/1/members/2" });
  });

  test("is null for somebody who left or whose account is gone", async () => {
    discord.refuse(404, DiscordErrorCode.UnknownMember);
    expect(await guilds.getMember("2")).toBeNull();
    discord.refuse(404, DiscordErrorCode.UnknownUser);
    expect(await guilds.getMember("2")).toBeNull();
  });

  test("throws when the bot isn't in the server: that says nothing about the member", async () => {
    discord.refuse(404, DiscordErrorCode.UnknownGuild);
    await expect(guilds.getMember("2")).rejects.toBeInstanceOf(DiscordUnknownGuildError);
  });
});

test("a user is null only when Discord doesn't know the account", async () => {
  discord.refuse(404, DiscordErrorCode.UnknownUser);
  expect(await guilds.getUser("2")).toBeNull();
  expect(discord.last().path).toBe("/users/2");
  discord.answer(404, "<html>Not found</html>");
  await expect(guilds.getUser("2")).rejects.toMatchObject({ kind: "unavailable" });
});

test("a search sends what was typed as one value, and at most 1000 as the limit", async () => {
  discord.answer(200, []);
  await guilds.searchMembers("a&limit=5 b", 5000);
  expect(discord.last().path).toBe("/guilds/1/members/search?query=a%26limit%3D5+b&limit=1000");
});

test("the server comes with its member counts", async () => {
  discord.answer(200, { id: "1", approximate_member_count: 120 });
  expect(await guilds.getGuild()).toMatchObject({ approximate_member_count: 120 });
  expect(discord.last().path).toBe("/guilds/1?with_counts=true");
});

test("channels and roles are read from the server", async () => {
  discord.answer(200, [{ id: "4" }]);
  expect(await guilds.listChannels()).toMatchObject([{ id: "4" }]);
  expect(discord.last().path).toBe("/guilds/1/channels");
  discord.answer(200, [{ id: "3" }]);
  expect(await guilds.listRoles()).toMatchObject([{ id: "3" }]);
  expect(discord.last().path).toBe("/guilds/1/roles");
});

test("a new channel and a new role are sent as given, with the reason in the header only", async () => {
  discord.answer(201, { id: "4" });
  const channel = {
    name: "Members: 12",
    type: DiscordChannelType.GuildVoice,
    permission_overwrites: [{ id: "1", type: 0 as const, deny: "1048576" }],
  };
  expect(await guilds.createChannel({ ...channel, reason: "Statistics" })).toMatchObject({ id: "4" });
  expect(discord.last()).toMatchObject({ method: "POST", path: "/guilds/1/channels" });
  expect(discord.last().body).toEqual(channel);
  expect(discord.last().headers.get("x-audit-log-reason")).toBe("Statistics");

  discord.answer(200, { id: "3" });
  expect(await guilds.createRole({ name: "Live", hoist: true, reason: "Live role" })).toMatchObject({ id: "3" });
  expect(discord.last()).toMatchObject({ method: "POST", path: "/guilds/1/roles" });
  // Left out, Discord gives the role everything that @everyone has.
  expect(discord.last().body).toEqual({ name: "Live", hoist: true, permissions: "0" });
});

describe("leave", () => {
  test("takes the bot out of this server", async () => {
    discord.answer(204);
    await guilds.leave();
    expect(discord.last()).toMatchObject({ method: "DELETE", path: "/users/@me/guilds/1", body: undefined });
  });

  test("is done when the bot isn't in it, and not when Discord couldn't say", async () => {
    discord.refuse(404, DiscordErrorCode.UnknownGuild);
    await expect(guilds.leave()).resolves.toBeUndefined();
    discord.answer(500, "");
    await expect(guilds.leave()).rejects.toMatchObject({ kind: "unavailable" });
  });
});

describe("listChannelMessages", () => {
  const page = (from: number, count: number) => Array.from({ length: count }, (_, i) => ({ id: String(from - i) }));

  test("reads back page by page and gives them oldest first", async () => {
    discord.answer(200, page(300, 100));
    discord.answer(200, page(200, 20));
    const messages = await guilds.listChannelMessages("4");
    expect(discord.seen.map((request) => request.path)).toEqual(["/channels/4/messages?limit=100", "/channels/4/messages?limit=100&before=201"]);
    expect(messages).toHaveLength(120);
    expect([messages?.[0]?.id, messages?.at(-1)?.id]).toEqual(["181", "300"]);
  });

  test("keeps the newest when there are more than asked for", async () => {
    discord.answer(200, page(300, 100));
    const messages = await guilds.listChannelMessages("4", 3);
    expect(messages?.map((message) => message.id)).toEqual(["298", "299", "300"]);
    expect(discord.seen).toHaveLength(1);
  });

  test("is null for a deleted channel, and throws for one the bot can't see", async () => {
    discord.refuse(404, DiscordErrorCode.UnknownChannel);
    expect(await guilds.listChannelMessages("4")).toBeNull();
    discord.refuse(403, DiscordErrorCode.MissingAccess);
    await expect(guilds.listChannelMessages("4")).rejects.toMatchObject({ kind: "not_allowed" });
  });
});

test("the server's own commands win over global ones with the same name", async () => {
  discord.answer(200, [{ id: "10", name: "tag" }]);
  discord.answer(200, [{ id: "20", name: "tag" }, { id: "21", name: "help" }]);
  expect((await guilds.listApplicationCommands("7")).map((command) => command.id)).toEqual(["21", "10"]);
  expect(discord.seen.map((request) => request.path)).toEqual(["/applications/7/guilds/1/commands", "/applications/7/commands"]);
});
