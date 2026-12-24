import { afterEach, beforeEach, expect, jest, test } from "bun:test";
import * as bot from "@/test/fake-bot";
import { fillServer, linkServer } from "@/test/fill-server";
import { rowsOf } from "@/test/fake-database";

// The bot stops while one of its jobs waits for an answer that doesn't come.

const client = await bot.startBot();
const { stopJobs } = await import("./shutdown");
const { startServerChecks } = await import("@/modules/servers/lifecycle/server-checks");
const { forgetServer } = await import("@/modules/servers/sync-server");

const { gateway, idsIn, inServer, MEMBER_ID, OTHER_ID, OWN_SERVER } = bot;
const STREAMER = "90000000000000002";
const usual = globalThis.fetch;

beforeEach(() => {
  bot.resetBot();
  forgetServer(STREAMER);
  for (const id of [OWN_SERVER, STREAMER]) inServer(id);
  fillServer(OWN_SERVER);
  linkServer(STREAMER);
});
afterEach(() => {
  jest.useRealTimers();
  globalThis.fetch = usual;
});

/** Discord takes a question about who manages the server, and never answers it. */
function discordHangs(): Promise<void> {
  const { promise, resolve } = Promise.withResolvers<void>();
  const hang = (input: RequestInfo | URL, init?: RequestInit) => {
    if (!String(input).includes(`/guilds/${STREAMER}/permissions/`)) return usual(input, init);
    resolve();
    return new Promise<Response>(() => {});
  };
  globalThis.fetch = Object.assign(hang, usual);
  return promise;
}

/** Lets everything go on that doesn't wait for a timer. */
async function microtasks(): Promise<void> {
  for (let n = 0; n < 500; n++) await Promise.resolve();
}

test("the time people spent in voice is saved right away, and the bot stops within seconds", async () => {
  for (const id of [MEMBER_ID, OTHER_ID]) {
    gateway("VOICE_STATE_UPDATE", bot.voicePayload(OWN_SERVER, id, idsIn(OWN_SERVER).talk));
    await bot.settle();
  }
  const sessions = rowsOf("discord_voice_sessions");
  expect(sessions.map((row) => row.left_at ?? null)).toEqual([null, null]);

  const asked = discordHangs();
  startServerChecks(client);
  await asked;
  jest.useFakeTimers();
  let stopped = false;
  void stopJobs().then(() => (stopped = true));
  await microtasks();
  expect(sessions.every((row) => typeof row.left_at === "string")).toBe(true);
  expect(stopped).toBe(false);

  jest.advanceTimersByTime(3_000);
  await microtasks();
  expect(stopped).toBe(true);
});
