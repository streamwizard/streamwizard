import { afterAll, beforeEach, expect, mock, spyOn, test } from "bun:test";
import * as auth from "@/lib/auth";
import { env } from "@/lib/env";
import * as access from "@/server/discord/servers/access";
import { NOT_YOURS } from "@/server/discord/servers/action";
import { resetSends } from "@/server/discord/servers/send-limit";
import { fakeDiscord } from "../../../test/fake-discord";

const GUILD = "500000000000000021";
const BOT = "500000000000000001";
const NEW = "500000000000000099";
Object.assign(env, { DISCORD_CLIENT_ID: BOT, DISCORD_BOT_TOKEN: "bot-token" });
const MAKE = `POST /guilds/${GUILD}/channels`;

const realCache = { ...(await import("next/cache")) };
mock.module("next/cache", () => ({ ...realCache, revalidatePath: () => {} }));
const discord = fakeDiscord();
const signedIn = spyOn(auth, "tryAuthContext");
const check = spyOn(access, "checkDiscordServer");
afterAll(() => {
  for (const spy of [signedIn, check]) spy.mockRestore();
  discord.restore();
  mock.module("next/cache", () => realCache);
});
const { makeDiscordChannel } = await import("./channels");

const wanted = { guildId: GUILD, name: " rules ", readOnly: true };

beforeEach(() => {
  resetSends();
  signedIn.mockReset().mockResolvedValue({ user: { id: "user-1" } } as never);
  check.mockReset().mockResolvedValue({ status: "active", server: { guild_id: GUILD, user_id: "user-1" }, settings: {}, limits: {} } as never);
  discord.answer({ [MAKE]: () => Response.json({ id: NEW, name: "rules", type: 0 }) });
});

test("makes a channel that everybody reads and the bot writes in", async () => {
  expect(await makeDiscordChannel(wanted)).toEqual({ success: true, id: NEW });
  // @everyone has the server's own id. View Channel is 1024 and Send Messages 2048.
  const bot = { id: BOT, type: 1, allow: "3072" };
  expect(discord.calls.map(({ json }) => json)).toMatchObject([{ name: "rules", type: 0, permission_overwrites: [{ id: GUILD, type: 0, deny: "2048" }, bot] }]);

  await makeDiscordChannel({ ...wanted, readOnly: false });
  expect(discord.calls[1]!.json).toMatchObject({ permission_overwrites: [bot] });
});

test("says so when the bot may not, and tells a doubt from a no", async () => {
  discord.answer({ [MAKE]: () => Response.json({ code: 50013, message: "Missing Permissions" }, { status: 403 }) });
  expect(await makeDiscordChannel(wanted)).toEqual({ success: true, id: null });
  discord.answer({ [MAKE]: () => new Response("", { status: 503 }) });
  expect(await makeDiscordChannel(wanted)).toMatchObject({ success: false, error: expect.stringContaining("Look in your server") });
});

test("makes nothing in somebody else's server, or without a name", async () => {
  expect((await makeDiscordChannel({ ...wanted, name: "  " })).success).toBe(false);
  check.mockResolvedValue({ status: "not_found" } as never);
  expect(await makeDiscordChannel(wanted)).toEqual({ success: false, error: NOT_YOURS });
  expect(discord.calls).toEqual([]);
});
