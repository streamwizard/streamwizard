import { describe, expect, test } from "bun:test";
import { DiscordErrorCode, DiscordUnavailableError, whyPingNotAllowed, type PingCheck } from "../index";
import { DiscordPermission } from "../roles/permissions";
import { fakeDiscord } from "../test/fake-discord";

const discord = fakeDiscord();
const [BOT, ADDER, ROLE] = ["900", "5", "10"];
const MAY = { permissions: String(DiscordPermission.MentionEveryone) };
const MAY_NOT = { permissions: "0" };
const check = (ping: string, over: Partial<PingCheck> = {}) =>
  whyPingNotAllowed({ guildId: "1", channelId: "2", ping, addedBy: ADDER, botId: BOT, ...over });

describe("everyone and here", () => {
  test("when both the account that added the bot and the bot may", async () => {
    discord.answer(200, MAY);
    discord.answer(200, MAY);
    expect(await check("everyone")).toBeNull();
    expect(discord.seen.map(({ path }) => path.split("/").at(-1))).toEqual([ADDER, BOT]);
  });

  test("not when that account may not, whatever the bot may", async () => {
    discord.answer(200, MAY_NOT);
    discord.answer(200, { id: "1", owner_id: "77" });
    expect(await check("here")).toBe("adder_may_not");
  });

  test("the server's owner always may", async () => {
    discord.answer(200, MAY_NOT);
    discord.answer(200, { id: "1", owner_id: ADDER });
    discord.answer(200, MAY);
    expect(await check("everyone")).toBeNull();
  });

  test("not when that account left the server, or is gone from StreamWizard", async () => {
    discord.refuse(404, DiscordErrorCode.UnknownMember);
    expect(await check("everyone")).toBe("adder_may_not");
    expect(await check("everyone", { addedBy: null })).toBe("adder_may_not");
  });

  test("not when the bot may not", async () => {
    discord.answer(200, MAY);
    discord.answer(200, MAY_NOT);
    expect(await check("everyone")).toBe("bot_may_not");
  });
});

test("a role that is there, and that anybody or the bot may mention", async () => {
  discord.answer(200, [{ id: ROLE, mentionable: true }]);
  expect(await check(ROLE)).toBeNull();
  discord.answer(200, [{ id: ROLE, mentionable: false }]);
  discord.answer(200, MAY_NOT);
  expect(await check(ROLE)).toBe("bot_may_not");
  discord.answer(200, []);
  expect(await check(ROLE)).toBe("role_gone");
  expect(await check("1")).toBe("role_gone");
});

test("no answer is never a no", async () => {
  discord.answer(502, "Bad gateway");
  await expect(check("everyone")).rejects.toBeInstanceOf(DiscordUnavailableError);
  const seen = discord.seen.length;
  await expect(check(ROLE, { beforeAsking: () => Promise.reject(new Error("no turn")) })).rejects.toThrow("no turn");
  expect(discord.seen).toHaveLength(seen);
});
