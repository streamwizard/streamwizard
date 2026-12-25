import { afterEach, describe, expect, setSystemTime, test } from "bun:test";
import { createRateLimits } from "@/modules/limits/rate";
import { memoryStore } from "@/modules/limits/test-kit";
import type { StepResult, StepServices } from "../types";
import { autoModMessageHandler, blockedTermHandler } from "./automod";
import { banHandler, moderatorHandler, resolveUnbanRequestHandler } from "./bans";
import { endPollHandler, endPredictionHandler } from "./end-poll";
import { deleteMessageHandler, vipHandler } from "./moderation-actions";
import { startRaidHandler } from "./raid";
import { scheduleStreamHandler } from "./schedule";
import { ctx, findIn, httpError, scope, servicesWith } from "./test-kit";

/*
 * This engine stops while Twitch works on a call, so nobody hears the answer:
 * not a yes, and not a no either. The next try may only say what it knows.
 */

afterEach(() => void setSystemTime());

function servicesFor(twitch: Record<string, unknown>): StepServices {
  return { ...servicesWith(twitch), lostAnswers: createRateLimits(memoryStore()).lostAnswers };
}

/** A call the engine stops in, after Twitch did `work`. From then on Twitch answers `then` (a refusal), or does it again. */
function stopsIn(work: () => void = () => {}, then?: Error) {
  let calls = 0;
  const call = (): Promise<unknown> => {
    calls++;
    if (calls > 1 && then) return Promise.reject(then);
    work();
    return calls === 1 ? new Promise(() => {}) : Promise.resolve({});
  };
  return { call, calls: () => calls };
}

/** Runs a step until the engine stops, then once more. */
async function again(run: () => Promise<StepResult>, between: () => void = () => {}): Promise<StepResult> {
  void run();
  await Bun.sleep(5);
  between();
  return run();
}

const person = (state: string) => ({ userId: "67890", state });

describe("a person Twitch refuses for another reason", () => {
  /** The same refusal both times: the first one was never heard. */
  const refusals = [
    { name: "a ban of a mod", handler: banHandler, config: person("ban"), call: "banUser", status: 400, message: "The user specified in the user_id field may not be banned.", says: "Twitch didn't ban them" },
    { name: "making a banned person a mod", handler: moderatorHandler, config: person("add"), call: "setModerator", status: 400, message: "The user cannot become a moderator because they're banned from the channel.", says: "or banned" },
    { name: "making a mod a VIP", handler: vipHandler, config: person("add"), call: "setVip", status: 422, message: "The user in the user_id query parameter is a moderator. To make them a VIP, you must first remove them as a moderator.", says: "or a mod" },
  ];
  test.each(refusals)("$name isn't called done", async ({ handler, config, call, status, message, says }) => {
    const refused = stopsIn(undefined, httpError(status, { message }));
    const services = servicesFor({ moderation: { [call]: refused.call } });
    expect(await again(() => handler.run({ config, scope, ctx, services }))).toEqual({ skip: expect.stringContaining(says) });
  });

  const done = [
    { name: "a ban", handler: banHandler, config: person("ban"), call: "banUser", status: 400, message: "The user specified in the user_id field is already banned.", says: "Banned them" },
    { name: "an unban", handler: banHandler, config: person("unban"), call: "unbanUser", status: 400, message: "The user specified in the user_id query parameter is not banned.", says: "Unbanned them" },
    { name: "a new mod", handler: moderatorHandler, config: person("add"), call: "setModerator", status: 400, message: "The user is already a moderator in the broadcaster's chat room.", says: "Made them a mod" },
    { name: "a mod taken away", handler: moderatorHandler, config: person("remove"), call: "setModerator", status: 400, message: "The user is not a moderator in the broadcaster's chat room.", says: "Took mod away" },
    { name: "a new VIP", handler: vipHandler, config: person("add"), call: "setVip", status: 422, message: "The user in the user_id query parameter is already a VIP.", says: "Made them a VIP" },
    { name: "a VIP taken away", handler: vipHandler, config: person("remove"), call: "setVip", status: 422, message: "The user in the user_id query parameter is not a VIP in the broadcaster's channel.", says: "Took VIP away" },
  ];
  test.each(done)("$name that did happen is", async ({ handler, config, call, status, message, says }) => {
    const services = servicesFor({ moderation: { [call]: stopsIn(undefined, httpError(status, { message })).call } });
    expect(await again(() => handler.run({ config, scope, ctx, services }))).toEqual({ ok: true, message: says });
  });
});

describe("a decision somebody else may have made", () => {
  test("isn't called ours: a held message and an unban request", async () => {
    const message = servicesFor({ moderation: { resolveHeldMessage: stopsIn(undefined, httpError(400)).call } });
    const held = { event: { messageId: "m", reason: "automod" }, steps: {} };
    expect(await again(() => autoModMessageHandler.run({ config: { action: "allow" }, scope: held, ctx, services: message }))).toEqual({ skip: expect.stringContaining("this step or someone else") });
    const request = servicesFor({ moderation: { resolveUnbanRequest: stopsIn(undefined, httpError(400)).call } });
    const asked = { event: { requestId: "r" }, steps: {} };
    expect(await again(() => resolveUnbanRequestHandler.run({ config: { state: "approve", note: "" }, scope: asked, ctx, services: request }))).toEqual({ skip: expect.stringContaining("this step or someone else") });
  });
});

describe("a prediction", () => {
  const outcomes = [
    { id: "yes", title: "Yes" },
    { id: "no", title: "No" },
  ];
  const open = () => ({ id: "one", status: "LOCKED", winning_outcome_id: null as string | null, created_at: new Date(Date.now() - 600_000).toISOString(), outcomes });

  function step(config: Record<string, unknown>, first: () => void, latest: () => unknown) {
    const ended: string[] = [];
    const stops = stopsIn(first);
    const endPrediction = (id: string) => (ended.push(id), stops.call());
    const services = servicesFor({ predictions: { getLatestPrediction: async () => latest(), endPrediction } });
    return { ended, run: () => endPredictionHandler.run({ config, scope, ctx, services }) };
  }

  test("that ended with another result isn't called ours", async () => {
    let now = open();
    const { ended, run } = step({ action: "resolve", winner: "Yes" }, () => {}, () => now);
    expect(await again(run, () => void (now = { ...now, status: "RESOLVED", winning_outcome_id: "no" }))).toEqual({ skip: expect.stringContaining("another result") });
    let paid = open();
    const cancel = step({ action: "cancel" }, () => {}, () => paid);
    expect(await again(cancel.run, () => void (paid = { ...paid, status: "RESOLVED", winning_outcome_id: "no" }))).toEqual({ skip: expect.stringContaining("another result") });
    expect([ended, cancel.ended]).toEqual([["one"], ["one"]]);
  });

  test("that ended the way this step wanted is", async () => {
    let now = open();
    const { ended, run } = step({ action: "resolve", winner: "Yes" }, () => void (now = { ...now, status: "RESOLVED", winning_outcome_id: "yes" }), () => now);
    expect(await again(run)).toEqual({ ok: true, message: "Picked the winner: Yes" });
    expect(ended).toEqual(["one"]);
  });

  test("that started since is left alone", async () => {
    for (const config of [{ action: "resolve", winner: "Yes" }, { action: "cancel" }, { action: "lock" }]) {
      let now = { ...open(), status: "ACTIVE" };
      const { ended, run } = step(config, () => {}, () => now);
      const next = () => void (now = { ...now, id: "two", created_at: new Date(Date.now() + 1000).toISOString() });
      expect(await again(run, next)).toEqual({ skip: expect.stringContaining("may not have happened") });
      expect(ended).toEqual(["one"]);
    }
  });
});

test("a poll that started since is left alone", async () => {
  let poll = { id: "one", status: "ACTIVE", started_at: new Date(Date.now() - 60_000).toISOString() };
  const ended: string[] = [];
  const stops = stopsIn();
  const services = servicesFor({ polls: { getLatestPoll: async () => poll, endPoll: (id: string) => (ended.push(id), stops.call()) } });
  const next = () => void (poll = { ...poll, id: "two", started_at: new Date(Date.now() + 1000).toISOString() });
  expect(await again(() => endPollHandler.run({ config: { show: "results" }, scope, ctx, services }), next)).toEqual({ ok: true, message: "Ended the poll" });
  expect(ended).toEqual(["one"]);
});

test("a raid isn't started twice", async () => {
  const raid = stopsIn();
  const services = servicesFor({ raids: { startRaid: raid.call } });
  expect(await again(() => startRaidHandler.run({ config: { to: "67890" }, scope, ctx, services }))).toEqual({ skip: expect.stringContaining("may not have happened") });
  expect(raid.calls()).toBe(1);
});

test("a stream isn't put on the schedule for next week too when its time comes in between", async () => {
  // Monday, a minute before 19:00 in Amsterdam.
  setSystemTime(new Date("2026-06-01T16:59:30Z"));
  const segments: { id: string; start_time: string }[] = [];
  const createSegment = (segment: { start_time: string }) => {
    segments.push({ id: `s${segments.length + 1}`, start_time: segment.start_time });
    return segments.length === 1 ? new Promise(() => {}) : Promise.resolve(segments.at(-1));
  };
  const services = servicesFor({ schedule: { findSegment: findIn(segments), createSegment } });
  const config = { when: { days: [1], time: "19:00", timeZone: "Europe/Amsterdam" }, minutes: 60, recurring: false, title: "", category: "" };
  const result = await again(
    () => scheduleStreamHandler.run({ config, scope, ctx, services }),
    () => setSystemTime(new Date("2026-06-01T17:00:30Z")),
  );
  expect(result).toMatchObject({ ok: true, outputs: { segmentId: "s1", startsAt: "2026-06-01T17:00:00.000Z" } });
  expect(segments).toHaveLength(1);
});

describe("something that is gone by the next try", () => {
  test("a blocked term and a chat message were taken away, not missing", async () => {
    let term: { id: string } | null = { id: "t" };
    const removeBlockedTerm = stopsIn(() => void (term = null)).call;
    const terms = servicesFor({ moderation: { findBlockedTerm: async () => term, removeBlockedTerm } });
    expect(await again(() => blockedTermHandler.run({ config: { term: "spam", state: "remove" }, scope, ctx, services: terms }))).toEqual({ ok: true, message: 'Unblocked "spam"' });

    const chat = servicesFor({ moderation: { deleteChatMessage: stopsIn(undefined, httpError(404)).call } });
    const said = { event: { messageId: "m", user: { id: "67890" } }, steps: {} };
    expect(await again(() => deleteMessageHandler.run({ config: {}, scope: said, ctx, services: chat }))).toEqual({ ok: true, message: "Deleted the chat message" });
  });
});
