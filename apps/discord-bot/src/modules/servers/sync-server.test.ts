import { beforeEach, expect, spyOn, test } from "bun:test";
import * as bot from "@/test/fake-bot";
import { linkServer } from "@/test/fill-server";
import { rowsOf } from "@/test/fake-database";

// When a feature gets its first pass in a streamer's server.

const client = await bot.startBot();
const { dropServerAccess } = await import("./access");
const { forgetServer, syncServer } = await import("./sync-server");
const { voiceFeature } = await import("@/lib/voice/feature");
const { twitchRolesFeature } = await import("@/modules/members/feature");

const STREAMER = "90000000000000002";
const starts = spyOn(voiceFeature, "start");

beforeEach(() => {
  bot.resetBot();
  forgetServer(STREAMER);
  starts.mockReset();
  starts.mockResolvedValue(undefined);
  bot.inServer(STREAMER);
});

/** Without `switchedOn` it is the hourly check, which only knows what is saved. */
async function sync(switchedOn: string[] = []): Promise<void> {
  dropServerAccess(STREAMER);
  await syncServer(client.guilds.cache.get(STREAMER)!, switchedOn);
}
const setVoice = (on: boolean) => Object.assign(rowsOf("discord_server_settings").find((row) => row.guild_id === STREAMER)!, { voice_enabled: on });

test("a feature that went on while the dashboard couldn't reach the bot starts with the next check, once", async () => {
  linkServer(STREAMER, {}, { voice_enabled: false });
  await sync();
  expect(starts).not.toHaveBeenCalled();
  setVoice(true);
  await sync();
  await sync();
  expect(starts).toHaveBeenCalledTimes(1);
});

test("one that went off and on again starts again", async () => {
  linkServer(STREAMER);
  await sync();
  setVoice(false);
  await sync();
  setVoice(true);
  await sync();
  expect(starts).toHaveBeenCalledTimes(2);
});

test("one the dashboard says just went on starts right away, also when it was on before", async () => {
  linkServer(STREAMER);
  await sync();
  await sync(["voice"]);
  expect(starts).toHaveBeenCalledTimes(2);
});

test("a start that failed is done again, and only that one", async () => {
  linkServer(STREAMER);
  const others = spyOn(twitchRolesFeature, "start").mockResolvedValue(undefined);
  starts.mockRejectedValueOnce(new Error("no answer"));
  await sync();
  await sync();
  const times = others.mock.calls.length;
  others.mockRestore();
  expect(starts).toHaveBeenCalledTimes(2);
  expect(times).toBe(1);
});
