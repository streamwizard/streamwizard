import { describe, expect, test } from "bun:test";
import { DiscordApi, DiscordForbiddenError } from "../index";
import { fakeDiscord } from "../test/fake-discord";

const discord = fakeDiscord();
const { invites } = new DiscordApi({ guildId: "1" });
const link = { code: "abc", channel: { id: "4", name: "general", type: 0 }, expires_at: null };
const counts = { uses: 0, max_uses: 0, max_age: 0, temporary: false, created_at: "2026-12-01T00:00:00Z" };

describe("list", () => {
  test("gives every link with its count, a zero included", async () => {
    discord.answer(200, [{ ...link, ...counts }, { ...link, ...counts, code: "def", uses: 12 }]);
    expect((await invites.list()).map(({ code, uses }) => [code, uses])).toEqual([["abc", 0], ["def", 12]]);
    expect(discord.last()).toMatchObject({ method: "GET", path: "/guilds/1/invites" });
  });

  test("is empty for a server without links", async () => {
    discord.answer(200, []);
    expect(await invites.list()).toEqual([]);
  });

  test("throws when Discord leaves the counts out", async () => {
    discord.answer(200, [link]);
    const error = await invites.list().catch((e: unknown) => e);
    expect(error).toBeInstanceOf(DiscordForbiddenError);
    expect(error).toMatchObject({ kind: "not_allowed" });
  });
});

test("the server's own address comes with its count, or is null", async () => {
  discord.answer(200, { code: "example", uses: 40 });
  expect(await invites.getVanity()).toEqual({ code: "example", uses: 40 });
  expect(discord.last()).toMatchObject({ method: "GET", path: "/guilds/1/vanity-url" });
  discord.answer(200, { code: null, uses: 0 });
  expect(await invites.getVanity()).toBeNull();
  discord.answer(200, {});
  await expect(invites.getVanity()).rejects.toMatchObject({ kind: "unavailable" });
});
