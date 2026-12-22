import { describe, expect, test } from "bun:test";
import { STREAMWIZARD_BOT_USER_ID } from "@repo/twitch-api";
import { sentChatKey } from "@repo/workflows/sent-chat";
import { createRateLimits } from "@/modules/limits/rate";
import { memoryStore } from "@/modules/limits/test-kit";
import type { StepServices } from "../types";
import { announcementHandler } from "./announcement";
import { createClipHandler } from "./clip";
import { answerLost } from "./once";
import { pollHandler } from "./poll";
import { predictionHandler } from "./prediction";
import { sendChatHandler } from "./send-chat";
import { shoutoutHandler } from "./shoutout";
import { BROADCASTER, ctx, httpError, noAnswer, scope, servicesWith } from "./test-kit";

/* A call whose answer got lost: Twitch may have done it. It must not happen twice. */

/** Services on a real (in memory) store, as the engine wires them. */
function harness(twitch: Record<string, unknown>) {
  const store = memoryStore();
  const { rememberSentMessage, findSentChat, lostAnswers } = createRateLimits(store);
  const services: StepServices = { ...servicesWith(twitch), rememberSentMessage, findSentChat, lostAnswers };
  return { store, services };
}

/** A call that fails with `error` the first time and answers after that. */
function failsOnce<T>(error: Error, answer: T) {
  const calls: unknown[] = [];
  return { calls, call: async (params: unknown) => (calls.push(params) === 1 ? Promise.reject(error) : answer) };
}

describe("an answer that got lost", () => {
  test("is a broken connection, a timeout or a gateway that gave up; not a refused one, a clear error or a failed login", () => {
    expect(["ECONNRESET", "ECONNABORTED", "ETIMEDOUT"].map((code) => answerLost(noAnswer(code)))).toEqual([true, true, true]);
    expect([502, 504].map((status) => answerLost(httpError(status)))).toEqual([true, true]);
    expect([400, 429, 500, 503].map((status) => answerLost(httpError(status)))).toEqual([false, false, false, false]);
    expect(["ECONNREFUSED", "ENOTFOUND"].map((code) => answerLost(noAnswer(code)))).toEqual([false, false]);
    expect(answerLost(noAnswer("ECONNRESET", "https://id.twitch.tv/oauth2/token"))).toBe(false);
    expect(answerLost(new Error("our own bug"))).toBe(false);
  });
});

describe("chat message", () => {
  const config = { message: "Welcome  {{ event.from.name }}! ", sendAs: "bot" };
  const said = { data: [{ message_id: "m-new", is_sent: true }] };
  const send = (services: StepServices) => sendChatHandler.run({ config, scope, ctx, services });

  test("that did reach chat isn't sent again: its id is found and remembered", async () => {
    const chat = failsOnce(noAnswer(), said);
    const { store, services } = harness({ chat: { sendMessage: chat.call } });
    await expect(send(services)).rejects.toMatchObject({ retryable: true });
    await store.set(sentChatKey(BROADCASTER, STREAMWIZARD_BOT_USER_ID, "Welcome SampleViewer!"), "m-lost", "EX", "300");
    expect(await send(services)).toEqual({ ok: true, message: "Sent a chat message", outputs: { messageId: "m-lost" } });
    expect(chat.calls).toHaveLength(1);
    expect(await store.exists("wf:sent:m-lost")).toBe(true);
  });

  test("that isn't in chat is sent again, also when an earlier run said the same", async () => {
    const chat = failsOnce(noAnswer(), said);
    const { store, services } = harness({ chat: { sendMessage: chat.call } });
    await store.set(sentChatKey(BROADCASTER, STREAMWIZARD_BOT_USER_ID, "Welcome SampleViewer!"), "m-before", "EX", "300");
    await services.rememberSentMessage("m-before", BROADCASTER, 0, null);
    await expect(send(services)).rejects.toMatchObject({ retryable: true });
    expect(await send(services)).toMatchObject({ outputs: { messageId: "m-new" } });
    expect(chat.calls).toHaveLength(2);
  });

  test("Twitch clearly didn't take (a 503) is sent again without looking", async () => {
    const chat = failsOnce(httpError(503), said);
    const { store, services } = harness({ chat: { sendMessage: chat.call } });
    await expect(send(services)).rejects.toMatchObject({ retryable: true });
    await store.set(sentChatKey(BROADCASTER, STREAMWIZARD_BOT_USER_ID, "Welcome SampleViewer!"), "m-other", "EX", "300");
    expect(await send(services)).toMatchObject({ outputs: { messageId: "m-new" } });
  });
});

describe("poll and prediction", () => {
  const steps = [
    { name: "poll", handler: pollHandler, config: { title: "Next game?", choices: ["A", "B"], seconds: 60 }, api: "polls", create: "createPoll", latest: "getLatestPoll", at: "started_at", output: "pollId" },
    { name: "prediction", handler: predictionHandler, config: { title: "Next game?", outcomes: ["A", "B"], seconds: 60 }, api: "predictions", create: "createPrediction", latest: "getLatestPrediction", at: "created_at", output: "predictionId" },
  ];
  for (const { name, handler, config, api, create, latest, at, output } of steps) {
    /** The step runs, loses its answer and runs again; `newest` is what Twitch then has. */
    async function twice(newest: unknown) {
      const made = failsOnce(noAnswer(), { id: "new" });
      const { services } = harness({ [api]: { [create]: made.call, [latest]: async () => newest } });
      const run = () => handler.run({ config, scope, ctx, services });
      await expect(run()).rejects.toMatchObject({ retryable: true });
      return { result: await run(), calls: made.calls.length };
    }

    test(`a ${name} that did start isn't started again`, async () => {
      const found = await twice({ id: "lost", title: "Next game?", [at]: new Date().toISOString() });
      expect(found).toMatchObject({ calls: 1, result: { ok: true, outputs: { [output]: "lost" } } });
    });

    test(`a ${name} that didn't start is started; an older one with the same question isn't it`, async () => {
      const older = { id: "old", title: "Next game?", [at]: new Date(Date.now() - 5 * 60_000).toISOString() };
      for (const newest of [null, older, { ...older, title: "Another", [at]: new Date().toISOString() }]) {
        expect(await twice(newest)).toMatchObject({ calls: 2, result: { outputs: { [output]: "new" } } });
      }
    });
  }
});

describe("steps Twitch can't be asked about afterwards", () => {
  test("aren't tried again, and the history says it may not have happened", async () => {
    const lost = async () => Promise.reject(noAnswer("ECONNABORTED"));
    const { services } = harness({ clips: { createClip: lost }, chat: { sendAnnouncement: lost, sendShoutout: lost } });
    const results = await Promise.all([
      createClipHandler.run({ config: { title: "", seconds: 30 }, scope, ctx, services }),
      announcementHandler.run({ config: { message: "hi", color: "primary" }, scope, ctx, services }),
      shoutoutHandler.run({ config: { userId: "67890" }, scope, ctx, services }),
    ]);
    for (const result of results) expect(result).toEqual({ skip: expect.stringContaining("may not have happened") });
  });
});
