import { afterAll, beforeEach, expect, spyOn, test } from "bun:test";
import * as sentry from "@repo/sentry";
import { env } from "@/lib/env";
import { fakeDiscord } from "../../../../test/fake-discord";

const GUILD = "500000000000000021";
const ID = "175928847299117063";
const ASK = `GET /users/${ID}`;

Object.assign(env, { DISCORD_BOT_TOKEN: "bot-token" });
const discord = fakeDiscord();
const report = spyOn(sentry, "reportError");
afterAll(() => {
  discord.restore();
  report.mockRestore();
});

const { forgetExampleMembers, readExampleMember } = await import("./example-member");

beforeEach(() => {
  forgetExampleMembers();
  report.mockReset();
  report.mockReturnValue(undefined);
});

test("has their name, picture and the day their account was made, and asks once", async () => {
  discord.answer({ [ASK]: () => Response.json({ id: ID, username: "mia_plays", global_name: "Mia", avatar: "abc" }) });
  expect(await readExampleMember(GUILD, ID)).toEqual({
    userId: ID,
    userName: "Mia",
    accountName: "mia_plays",
    accountCreated: Date.UTC(2016, 3, 30, 11, 18, 25, 796),
    avatarUrl: `https://cdn.discordapp.com/avatars/${ID}/abc.png?size=256`,
  });
  await readExampleMember(GUILD, ID);
  expect(discord.asked()).toEqual([ASK]);
});

test("somebody without a picture gets the one Discord shows for them", async () => {
  discord.answer({ [ASK]: () => Response.json({ id: ID, username: "mia_plays", global_name: null, avatar: null }) });
  const member = await readExampleMember(GUILD, ID);
  expect(member?.userName).toBe("mia_plays");
  expect(member?.avatarUrl).toMatch(/^https:\/\/cdn\.discordapp\.com\/embed\/avatars\/[0-5]\.png$/);
});

test("is nobody without an account, or when Discord doesn't answer", async () => {
  discord.answer({ [ASK]: () => Response.json({ message: "no" }, { status: 500 }) });
  expect(await readExampleMember(GUILD, null)).toBeNull();
  expect(discord.asked()).toEqual([]);
  expect(await readExampleMember(GUILD, ID)).toBeNull();
  expect(report.mock.calls[0]![1]).toBe("discord.welcome.example");
});
