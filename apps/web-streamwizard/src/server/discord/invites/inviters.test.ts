import { afterAll, beforeEach, expect, spyOn, test } from "bun:test";
import * as sentry from "@repo/sentry";
import { env } from "@/lib/env";
import { fakeDiscord } from "../../../../test/fake-discord";

const GUILD = "500000000000000021";
const LIST = `GET /guilds/${GUILD}/invites`;
const user = (id: string, username: string, global_name: string | null = null) => ({ id, username, global_name });

Object.assign(env, { DISCORD_BOT_TOKEN: "bot-token" });
const discord = fakeDiscord();
const report = spyOn(sentry, "reportError");
afterAll(() => {
  discord.restore();
  report.mockRestore();
});

const { forgetInviterNames, readInviterNames } = await import("./inviters");

beforeEach(() => {
  forgetInviterNames();
  report.mockReset();
  report.mockReturnValue(undefined);
});

test("takes the names from the server's list, and asks only for who isn't in it", async () => {
  discord.answer({
    [LIST]: () => Response.json([{ code: "a", uses: 1, inviter: user("1", "mia", "Mia") }]),
    "GET /users/2": () => Response.json(user("2", "tom")),
  });
  expect([...(await readInviterNames(GUILD, ["1", "2", "1"], { mayList: true }))]).toEqual([["1", "Mia"], ["2", "tom"]]);
  expect(discord.asked()).toEqual([LIST, "GET /users/2"]);

  await readInviterNames(GUILD, ["1", "2"], { mayList: true });
  expect(discord.asked()).toHaveLength(2);
});

test("doesn't ask for the list when the bot may not read it", async () => {
  discord.answer({ "GET /users/1": () => Response.json(user("1", "mia")) });
  expect((await readInviterNames(GUILD, ["1"], { mayList: false })).get("1")).toBe("mia");
  expect(discord.asked()).toEqual(["GET /users/1"]);
});

test("a server with many inviters costs a few requests at most", async () => {
  const ids = Array.from({ length: 40 }, (_, index) => String(index + 1));
  discord.answer(Object.fromEntries(ids.map((id) => [`GET /users/${id}`, () => Response.json(user(id, `user${id}`))])));
  expect((await readInviterNames(GUILD, ids, { mayList: false })).size).toBe(10);
  expect(discord.calls).toHaveLength(10);
});

test("leaves the names out when Discord doesn't answer, and says so to us", async () => {
  discord.answer({ [LIST]: () => Response.json({ message: "no" }, { status: 500 }) });
  expect((await readInviterNames(GUILD, ["1"], { mayList: true })).size).toBe(0);
  expect(report.mock.calls[0]![1]).toBe("discord.invites.names");
});
