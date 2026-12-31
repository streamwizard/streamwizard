import { afterAll, beforeAll, beforeEach, expect, it, setSystemTime } from "bun:test";
import * as bot from "@/test/fake-bot";
import { functions, rowsOf } from "@/test/fake-database";

// Two voice events of the same server right after each other, while the
// database is still busy with the first one.

const { invalidateSettingsCache, shutdownTracker } = await import("./activity-tracker");
const OWN = bot.OWN_SERVER;
const { talk, lobby } = bot.idsIn(OWN);

const answer = globalThis.fetch;
/** Set to hold back new voice sessions until it is done. */
let busy: Promise<void> | null = null;
let now = Date.parse("2027-03-01T08:00:00.000Z");
let credited: Record<string, number>;

const sit = (userId: string, channelId: string | null) => bot.gateway("VOICE_STATE_UPDATE", bot.voicePayload(OWN, userId, channelId));
const openRows = () => rowsOf("discord_voice_sessions").filter((row) => !row.left_at).map((row) => [row.user_id, row.channel_id]);

/** Everything in `events` happens before the database saves the first session. */
async function whileBusy(events: () => void | Promise<void>): Promise<void> {
  const { promise, resolve } = Promise.withResolvers<void>();
  busy = promise;
  await events();
  await bot.settle();
  busy = null;
  resolve();
  await bot.settle();
}

beforeAll(async () => {
  await bot.startBot();
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    if (init?.method === "POST" && String(input).includes("/discord_voice_sessions")) await busy;
    return answer(input, init);
  }) as typeof fetch;
});
afterAll(() => {
  globalThis.fetch = answer;
  setSystemTime();
});
beforeEach(async () => {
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
});

it("counts nothing for who is alone again before their session was saved", async () => {
  sit(bot.OTHER_ID, talk);
  await bot.settle();
  await whileBusy(async () => {
    sit(bot.MEMBER_ID, talk);
    await bot.settle();
    sit(bot.MEMBER_ID, null);
  });
  expect(openRows()).toEqual([]);
  setSystemTime((now += 8 * 3_600_000));
  sit(bot.OTHER_ID, null);
  await bot.settle();
  expect(credited).toEqual({});
  expect(bot.reported).toEqual([]);
});

it("keeps one session for who switches channels before it was saved", async () => {
  sit(bot.OTHER_ID, talk);
  sit(bot.OWNER_ID, lobby);
  await bot.settle();
  await whileBusy(async () => {
    sit(bot.MEMBER_ID, talk);
    await bot.settle();
    sit(bot.MEMBER_ID, lobby);
  });
  expect(openRows().sort()).toEqual([
    [bot.OWNER_ID, lobby],
    [bot.MEMBER_ID, lobby],
  ]);
});
