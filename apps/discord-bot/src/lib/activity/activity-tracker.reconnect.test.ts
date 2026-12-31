import { afterAll, beforeAll, beforeEach, expect, it, setSystemTime } from "bun:test";
import type { Client } from "discord.js";
import * as bot from "@/test/fake-bot";
import { functions, rowsOf } from "@/test/fake-database";

// Discord doesn't tell who came and went while the connection was gone or the
// server was out. It only sends who is in voice now.

const { invalidateSettingsCache, reconcileVoiceSessions, shutdownTracker } = await import("./activity-tracker");
const OWN = bot.OWN_SERVER;
const MINUTE = 60_000;
const { talk } = bot.idsIn(OWN);

let now = Date.parse("2027-03-01T08:00:00.000Z");
let credited: Record<string, number>;

const pass = (ms: number) => setSystemTime((now += ms));
const sit = async (userId: string, channelId: string | null) => {
  bot.gateway("VOICE_STATE_UPDATE", bot.voicePayload(OWN, userId, channelId));
  await bot.settle();
};
const openRows = () => rowsOf("discord_voice_sessions").filter((row) => !row.left_at).map((row) => row.user_id);

/** The server is gone for a moment and comes back with these people in voice. */
async function outage(inVoice: string[]): Promise<void> {
  bot.gateway("GUILD_DELETE", { id: OWN, unavailable: true });
  bot.gateway("GUILD_CREATE", { ...bot.serverPayload(OWN), unavailable: false, voice_states: inVoice.map((userId) => bot.voicePayload(OWN, userId, talk)) });
  await bot.settle();
}

let client: Client;

beforeAll(async () => {
  client = await bot.startBot();
});
afterAll(() => {
  setSystemTime();
});
beforeEach(async () => {
  await bot.settle();
  await shutdownTracker();
  bot.resetBot();
  invalidateSettingsCache(OWN);
  setSystemTime(now);
  credited = {};
  functions.increment_daily_activity = (args) => {
    const userId = String(args.p_user_id);
    credited[userId] = (credited[userId] ?? 0) + Number(args.p_voice_seconds);
  };
  bot.inServer(OWN);
  await sit(bot.MEMBER_ID, talk);
  await sit(bot.OTHER_ID, talk);
  pass(10 * MINUTE);
});

it("stops counting who left voice during an outage", async () => {
  await outage([]);
  expect(openRows()).toEqual([]);
  pass(20 * 60 * MINUTE);
  await shutdownTracker();
  expect(credited).toEqual({ [bot.MEMBER_ID]: 600, [bot.OTHER_ID]: 600 });
  expect(bot.reported).toEqual([]);
});

it("stops counting who stayed behind alone", async () => {
  await outage([bot.OTHER_ID]);
  pass(5 * 60 * MINUTE);
  await sit(bot.OTHER_ID, null);
  expect(credited).toEqual({ [bot.MEMBER_ID]: 600, [bot.OTHER_ID]: 600 });
});

it("keeps the time of who is still talking", async () => {
  await outage([bot.MEMBER_ID, bot.OTHER_ID]);
  pass(10 * MINUTE);
  await sit(bot.MEMBER_ID, null);
  expect(credited).toEqual({ [bot.MEMBER_ID]: 1200, [bot.OTHER_ID]: 1200 });
});

it("starts counting who sat down during an outage", async () => {
  await sit(bot.OTHER_ID, null);
  credited = {};
  await outage([bot.MEMBER_ID, bot.OTHER_ID]);
  pass(5 * MINUTE);
  await sit(bot.OTHER_ID, null);
  expect(credited).toEqual({ [bot.MEMBER_ID]: 300, [bot.OTHER_ID]: 300 });
});

it("counts everybody once when the server comes back while the bot is still starting", async () => {
  await shutdownTracker();
  const starting = reconcileVoiceSessions(client);
  await outage([bot.MEMBER_ID, bot.OTHER_ID]);
  await starting;
  expect(openRows().sort()).toEqual([bot.MEMBER_ID, bot.OTHER_ID]);
});
