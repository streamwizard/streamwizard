import { afterAll, beforeEach, expect, setSystemTime, test } from "bun:test";
import * as bot from "@/test/fake-bot";
import { rowsOf } from "@/test/fake-database";
import { channels, goTo, placeOf, resetVoice, setUpServer } from "@/modules/voice/fake-voice";

// Our own server after an outage at Discord: nobody told who left their channel
// or sat down in the lobby. Streamers' servers have the server check for this.

await bot.startBot();
const { MEMBER_ID, OTHER_ID, OWN_SERVER } = bot;
const { lobby } = bot.idsIn(OWN_SERVER);

/** The server is gone for ten minutes and comes back with these people in voice. */
async function outage(inVoice: Record<string, string>): Promise<void> {
  bot.gateway("GUILD_DELETE", { id: OWN_SERVER, unavailable: true });
  setSystemTime(Date.now() + 10 * 60_000);
  const payload = bot.serverPayload(OWN_SERVER);
  bot.gateway("GUILD_CREATE", {
    ...payload,
    unavailable: false,
    channels: [...(payload.channels as unknown[]), ...channels.values()],
    voice_states: Object.entries(inVoice).map(([userId, channelId]) => bot.voicePayload(OWN_SERVER, userId, channelId)),
  });
  await bot.settle();
}

beforeEach(async () => {
  await bot.settle();
  resetVoice();
  setUpServer(OWN_SERVER, { own: true });
});
afterAll(() => {
  setSystemTime();
});

test("a channel that emptied during the outage is deleted, one with people in it stays", async () => {
  await goTo(OWN_SERVER, MEMBER_ID, lobby);
  await goTo(OWN_SERVER, OTHER_ID, lobby);
  expect(channels.size).toBe(2);
  const stays = placeOf(OTHER_ID)!;
  await outage({ [OTHER_ID]: stays });
  expect([...channels.keys()]).toEqual([stays]);
  expect(rowsOf("discord_voice_channels").map((row) => row.channel_id)).toEqual([stays]);
  expect(bot.reported).toEqual([]);
});

test("who sat down in the lobby during the outage gets a channel", async () => {
  await goTo(OWN_SERVER, MEMBER_ID, bot.idsIn(OWN_SERVER).talk);
  await outage({ [MEMBER_ID]: lobby });
  expect(channels.size).toBe(1);
  expect(placeOf(MEMBER_ID)).toBe([...channels.keys()][0]!);
});
