import { expect, test } from "bun:test";
import { DiscordErrorCode, DiscordUnavailableError, readServerRoles } from "../index";
import { fakeDiscord } from "../test/fake-discord";
import { DiscordPermission } from "./permissions";

const discord = fakeDiscord();
const BOT = "900";
const role = (id: string, position: number, permissions = "0") => ({ id, name: id, position, permissions, managed: false });
const ROLES = [role("1", 0), role("10", 5, String(DiscordPermission.ManageRoles)), role("11", 3)];

/** The answers in the order readServerRoles() asks: guild, roles, the bot, the person. The bot's id is only asked by the first test. */
function serverAnswers() {
  discord.answer(200, { id: "1", owner_id: "77" });
  discord.answer(200, ROLES);
}

test("asks who the bot is, and says what it and the person can do", async () => {
  discord.answer(200, { id: BOT });
  serverAnswers();
  discord.answer(200, { roles: ["10"] });
  discord.answer(200, { roles: ["11"] });
  const { roles, bot, actor } = await readServerRoles({ guildId: "1", actorUserId: "5" });
  expect(roles.map(({ id }) => id)).toEqual(["1", "10", "11"]);
  expect(bot).toEqual({ isOwner: false, canManageRoles: true, highestPosition: 5 });
  expect(actor).toEqual({ isOwner: false, canManageRoles: false, highestPosition: 3 });
});

test("knows the bot the second time, and leaves out a person nobody asked for", async () => {
  serverAnswers();
  discord.answer(200, { roles: [] });
  const { bot, actor } = await readServerRoles({ guildId: "1" });
  expect(bot).toEqual({ isOwner: false, canManageRoles: false, highestPosition: 0 });
  expect(actor).toBeNull();
  expect(discord.seen.map(({ path }) => path.split("?")[0])).toEqual(["/guilds/1", "/guilds/1/roles", `/guilds/1/members/${BOT}`]);
});

test("nobody can do anything in a server they aren't in", async () => {
  serverAnswers();
  discord.refuse(404, DiscordErrorCode.UnknownMember);
  discord.refuse(404, DiscordErrorCode.UnknownMember);
  expect(await readServerRoles({ guildId: "1", actorUserId: "5" })).toMatchObject({ bot: null, actor: null });
});

test("throws when the bot's own roles couldn't be read", async () => {
  serverAnswers();
  discord.answer(502, "Bad gateway");
  await expect(readServerRoles({ guildId: "1" })).rejects.toBeInstanceOf(DiscordUnavailableError);
});

test("a private channel that only Administrator shows the bot is hidden from somebody who can't see it", async () => {
  const VIEW = String(DiscordPermission.ViewChannel);
  const hiddenFrom = async (botRole: string, actorRoles: string[], letIn: string[] = []) => {
    discord.answer(200, { id: "1", owner_id: "77" });
    discord.answer(200, [role("1", 0, VIEW), role("10", 5, String(DiscordPermission.Administrator)), role("11", 3)]);
    discord.answer(200, { roles: [botRole] });
    discord.answer(200, { roles: actorRoles });
    const { isHiddenFromActor } = await readServerRoles({ guildId: "1", actorUserId: "5" });
    const overwrites = [{ id: "1", type: 0 as const, deny: VIEW }, ...letIn.map((id) => ({ id, type: 1 as const, allow: VIEW }))];
    return isHiddenFromActor({ id: "2", name: "mods", type: 0, parent_id: null, position: 0, permission_overwrites: overwrites });
  };
  expect(await hiddenFrom("10", ["11"])).toBe(true);
  expect(await hiddenFrom("10", ["10"])).toBe(false);
  expect(await hiddenFrom("10", ["11"], ["5"])).toBe(false);
  // Somebody let the bot in on purpose, or it made the channel itself.
  expect(await hiddenFrom("10", ["11"], [BOT])).toBe(false);
  // Without Administrator Discord's own list is right already.
  expect(await hiddenFrom("11", ["11"])).toBe(false);
});
