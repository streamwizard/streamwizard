import { afterAll, beforeEach, describe, expect, spyOn, test } from "bun:test";
import { combinePermissions, DiscordPermission } from "@repo/discord-api/permissions";
import { env } from "@/lib/env";
import * as lists from "@/server/workflows/discord-lists";
import { fakeDiscord } from "../../../../test/fake-discord";
import { checkChannel, checkPingInOwnChannel, checkPostChannel, checkRole, checkRoleToGive } from "./checked-ids";
import { loadServerOptions } from "./picker-options";

const GUILD = "500000000000000021";
const BOT = "500000000000000001";
const CHANNEL = "500000000000000031";
const ROLE = "500000000000000041";
const MOD_ROLE = "500000000000000042";
const server = { guild_id: GUILD, user_id: "user-1" };

Object.assign(env, { DISCORD_CLIENT_ID: BOT, DISCORD_BOT_TOKEN: "bot-token" });
process.env.DISCORD_BOT_TOKEN ??= "bot-token";
const discord = fakeDiscord();
const look = spyOn(lists, "lookAtServer");
afterAll(() => {
  look.mockRestore();
  discord.restore();
});

const ready = ({ channels = [{ id: CHANNEL, name: "live", type: 0 }], roles = [{ id: ROLE, name: "Fans" }, { id: MOD_ROLE, name: "Mods" }] }: { channels?: object[]; roles?: object[] } = {}) =>
  ({
    status: "ready",
    lists: {
      readAt: 0,
      channels,
      roles,
      whyNotGive: (id: string, { forModerators = false } = {}) => (id === MOD_ROLE && !forModerators ? "powerful" : null),
    },
  }) as never;
const why = (check: Promise<unknown>) => check.then(() => null, (error: Error) => [error.name, error.message]);
const PERMISSIONS = `GET /channels/${CHANNEL}/permissions/member/${BOT}`;

beforeEach(() => {
  look.mockReset().mockResolvedValue(ready());
  discord.answer({
    [PERMISSIONS]: () => Response.json({ permissions: combinePermissions([DiscordPermission.ViewChannel, DiscordPermission.SendMessages]).toString() }),
  });
});

describe("a channel or role from the browser", () => {
  test("counts when the server has it", async () => {
    expect(await checkChannel(server, CHANNEL, ["text"])).toMatchObject({ name: "live" });
    expect(await checkRole(server, ROLE)).toMatchObject({ name: "Fans" });
    expect(look).toHaveBeenCalledTimes(2);
  });

  test("is asked for once more before a no, so what was just made in Discord counts", async () => {
    look.mockResolvedValueOnce(ready({ channels: [] }));
    expect(await checkChannel(server, CHANNEL, ["text"])).toMatchObject({ name: "live" });
    expect(look.mock.calls.map(([, , options]) => options)).toEqual([{ again: false }, { again: true }]);
  });

  test("is refused when it isn't there, is another kind, or is everybody", async () => {
    expect(await why(checkChannel(server, "500000000000000099", ["text"]))).toEqual(["ActionError", expect.stringContaining("was deleted")]);
    expect(await why(checkChannel(server, CHANNEL, ["voice"]))).toEqual(["ActionError", expect.stringContaining("live is the wrong kind")]);
    look.mockResolvedValue(ready({ roles: [{ id: GUILD, name: "@everyone" }] }));
    expect(await why(checkRole(server, GUILD))).toEqual(["ActionError", expect.stringContaining("was deleted")]);
  });

  test("isn't called deleted when Discord doesn't answer", async () => {
    look.mockResolvedValue({ status: "not_answering" } as never);
    for (const check of [checkChannel(server, CHANNEL, ["text"]), checkRole(server, ROLE), checkRoleToGive(server, ROLE)]) {
      expect(await why(check)).toEqual(["ActionError", expect.stringContaining("Discord didn't answer")]);
    }
  });
});

test("a role that moderates is only for the rule about moderators", async () => {
  expect(await checkRoleToGive(server, MOD_ROLE, { forModerators: true })).toMatchObject({ name: "Mods" });
  expect(await why(checkRoleToGive(server, MOD_ROLE))).toEqual(["ActionError", expect.stringContaining("The bot can't give that role.")]);
});

describe("a channel to post in", () => {
  test("names every permission the bot misses there", async () => {
    expect(await checkPostChannel(server, CHANNEL)).toMatchObject({ id: CHANNEL });
    expect(await why(checkPostChannel(server, CHANNEL, ["EmbedLinks"]))).toEqual(["ActionError", "The bot can't post in #live yet. In Discord, give it Embed Links in that channel, then try again."]);
    discord.but({ [PERMISSIONS]: () => Response.json({ code: 50001, message: "Missing Access" }, { status: 403 }) });
    expect(await why(checkPostChannel(server, CHANNEL))).toEqual(["ActionError", expect.stringContaining("View Channels, Send Messages")]);
  });

  test("a failed look at the permissions isn't a missing permission", async () => {
    discord.but({ [PERMISSIONS]: () => new Response("", { status: 503 }) });
    expect(await why(checkPostChannel(server, CHANNEL))).toEqual(["ActionError", expect.stringContaining("Discord didn't answer")]);
  });
});

describe("a ping in a channel the bot makes itself", () => {
  const IN_SERVER = `GET /guilds/${GUILD}/permissions/member/${BOT}`;
  const may = (permission: bigint) => () => Response.json({ permissions: permission.toString() });

  test("works for every role when the bot may ping them in the server, or for a role everybody may mention", async () => {
    discord.but({ [IN_SERVER]: may(DiscordPermission.MentionEveryone) });
    expect(await why(checkPingInOwnChannel(server, ROLE))).toBeNull();
    discord.but({ [IN_SERVER]: may(DiscordPermission.SendMessages) });
    expect(await why(checkPingInOwnChannel(server, ROLE))).toEqual(["ActionError", expect.stringContaining("can't ping @Fans yet")]);
    look.mockResolvedValue(ready({ roles: [{ id: ROLE, name: "Fans", mentionable: true }] }));
    expect(await why(checkPingInOwnChannel(server, ROLE))).toBeNull();
    expect(new Set(discord.asked())).toEqual(new Set([IN_SERVER]));
  });

  test("no answer from Discord isn't a no", async () => {
    discord.but({ [IN_SERVER]: () => new Response("", { status: 503 }) });
    expect(await why(checkPingInOwnChannel(server, ROLE))).toEqual(["ActionError", expect.stringContaining("Discord didn't answer")]);
  });
});

describe("loadServerOptions", () => {
  test("gives the reason with a role the bot can't give", async () => {
    const options = await loadServerOptions(server);
    if (options.status !== "ready") throw new Error(options.text);
    expect(options.channels.map(({ value, kind }) => [value, kind])).toEqual([[CHANNEL, "text"]]);
    const mods = options.roles.find(({ value }) => value === MOD_ROLE);
    expect(mods?.notGiven).toBeTruthy();
    expect(mods?.notGivenToMods).toBeNull();
  });

  test("gives a sentence instead of an empty list when Discord doesn't answer", async () => {
    look.mockResolvedValue({ status: "not_answering" } as never);
    expect(await loadServerOptions(server)).toEqual({ status: "unread", text: expect.stringContaining("Discord didn't answer") });
  });
});
