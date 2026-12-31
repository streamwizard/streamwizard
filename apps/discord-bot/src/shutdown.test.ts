import { afterEach, beforeEach, expect, jest, spyOn, test } from "bun:test";
import * as bot from "@/test/fake-bot";
import { fillServer, linkServer } from "@/test/fill-server";
import { functions, rowsOf } from "@/test/fake-database";

// The bot stops while something is still going on: a request of a dashboard, or
// a job that waits for an answer that doesn't come.

const client = await bot.startBot();
const { supabase } = await import("@repo/supabase");
const { stopJobs } = await import("./shutdown");
const { startLogWorker } = await import("@/lib/log-channel/worker");
const { startServerChecks } = await import("@/modules/servers/lifecycle/server-checks");
const { forgetServer } = await import("@/modules/servers/sync-server");
const { beforeStop, postInTurn } = await import("@/modules/welcome/member-post");

const { gateway, idsIn, inServer, MEMBER_ID, OTHER_ID, OWN_SERVER } = bot;
const STREAMER = "90000000000000002";
const usual = globalThis.fetch;
const makeRequest = client.rest.options.makeRequest;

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
  client.rest.options.makeRequest = makeRequest;
});

/** Two people talk in our own server. Gives their sessions, which are open. */
async function peopleTalk() {
  for (const id of [MEMBER_ID, OTHER_ID]) {
    gateway("VOICE_STATE_UPDATE", bot.voicePayload(OWN_SERVER, id, idsIn(OWN_SERVER).talk));
    await bot.settle();
  }
  const sessions = rowsOf("discord_voice_sessions");
  expect(sessions.map((row) => row.left_at ?? null)).toEqual([null, null]);
  return sessions;
}

/** Discord takes a question about who manages the server, and only answers it when the test says so. */
function discordHangs() {
  const asked = Promise.withResolvers<void>();
  const answer = Promise.withResolvers<void>();
  const hang = (input: RequestInfo | URL, init?: RequestInit) => {
    if (!String(input).includes(`/guilds/${STREAMER}/permissions/`)) return usual(input, init);
    asked.resolve();
    return answer.promise.then(() => usual(input, init));
  };
  globalThis.fetch = Object.assign(hang, usual);
  return { asked: asked.promise, answer: answer.resolve };
}

/** Lets everything go on that doesn't wait for a timer. */
async function microtasks(): Promise<void> {
  for (let n = 0; n < 500; n++) await Promise.resolve();
}

test("what a dashboard asked is finished first, but not for longer than those seconds", async () => {
  const { promise: answered, resolve } = Promise.withResolvers<void>();
  const done = { short: false, long: false };
  void stopJobs(answered).then(() => (done.short = true));
  await bot.settle();
  expect(done.short).toBe(false);
  resolve();
  await bot.settle();
  expect(done.short).toBe(true);

  jest.useFakeTimers();
  void stopJobs(new Promise(() => {})).then(() => (done.long = true));
  await microtasks();
  expect(done.long).toBe(false);
  jest.advanceTimersByTime(3_000);
  await microtasks();
  expect(done.long).toBe(true);
});

test("the join, leave and boost messages that wait for their turn still go out", async () => {
  const first = Promise.withResolvers<void>();
  const sent: string[] = [];
  void postInTurn(STREAMER, "welcome", () => first.promise);
  void postInTurn(STREAMER, "welcome", async () => void sent.push("second"));
  let stopped = false;
  const stop = stopJobs(Promise.resolve()).then(() => (stopped = true));
  await bot.settle();
  expect(stopped).toBe(false);
  first.resolve();
  await stop;
  expect(sent).toEqual(["second"]);
});

test("so does one that isn't waiting yet, because the bot still looks something up for it", async () => {
  const lookedUp = Promise.withResolvers<void>();
  const sent: string[] = [];
  void beforeStop(async () => {
    await lookedUp.promise;
    await postInTurn(STREAMER, "leave", async () => void sent.push("goodbye"));
  });
  const stop = stopJobs(Promise.resolve());
  await bot.settle();
  lookedUp.resolve();
  await stop;
  expect(sent).toEqual(["goodbye"]);
});

test("the time people spent in voice is saved right away, and the bot stops within seconds", async () => {
  const sessions = await peopleTalk();
  const { asked, answer } = discordHangs();
  startServerChecks(client);
  await asked;
  jest.useFakeTimers();
  let stopped = false;
  void stopJobs(Promise.resolve()).then(() => (stopped = true));
  await microtasks();
  expect(sessions.every((row) => typeof row.left_at === "string")).toBe(true);
  expect(stopped).toBe(false);

  jest.advanceTimersByTime(3_000);
  await microtasks();
  expect(stopped).toBe(true);

  // Or the job would hold up the stop in the other test too.
  jest.useRealTimers();
  answer();
  await bot.settle();
});

test("a full log queue doesn't hold up the voice time or the stop", async () => {
  const sessions = await peopleTalk();
  const waiting = Array.from({ length: 20 }, (_, n) => ({
    id: n + 1,
    event_type: "member.joined",
    created_at: new Date().toISOString(),
    payload: { guild_id: OWN_SERVER, member: { id: MEMBER_ID, username: "x" }, account_created_at: "2026-01-01T00:00:00.000Z", member_count: 4 },
  }));
  functions.claim_platform_events = () => waiting.splice(0);
  const asked = Promise.withResolvers<void>();
  const answer = Promise.withResolvers<void>();
  let posts = 0;
  client.rest.options.makeRequest = async (url, init) => {
    if (init.method === "POST" && url.endsWith("/messages")) {
      posts++;
      asked.resolve();
      await answer.promise;
    }
    return makeRequest(url, init);
  };
  // The live connection to the database only wakes the worker, so the test does without.
  const live = { on: () => live, subscribe: () => live };
  const connect = spyOn(supabase.constructor.prototype, "channel").mockReturnValue(live);
  const disconnect = spyOn(supabase.constructor.prototype, "removeChannel").mockResolvedValue("ok");
  await startLogWorker(client);
  await asked.promise;

  let stopped = false;
  void stopJobs(Promise.resolve()).then(() => (stopped = true));
  await bot.settle();
  expect(sessions.every((row) => typeof row.left_at === "string")).toBe(true);
  expect(stopped).toBe(false);

  // The post it was at is finished. The others are for after the next start.
  answer.resolve();
  await bot.settle();
  expect(posts).toBe(1);
  expect(stopped).toBe(true);
  connect.mockRestore();
  disconnect.mockRestore();
});
