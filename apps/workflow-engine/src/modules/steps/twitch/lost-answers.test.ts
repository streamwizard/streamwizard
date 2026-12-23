import { describe, expect, test } from "bun:test";
import { createRateLimits } from "@/modules/limits/rate";
import { memoryStore } from "@/modules/limits/test-kit";
import type { StepServices } from "../types";
import { runAdHandler } from "./ads";
import { banHandler } from "./bans";
import { endPollHandler, endPredictionHandler } from "./end-poll";
import { markerHandler } from "./marker";
import { warnHandler } from "./moderation-actions";
import { answerLost } from "./once";
import { cancelRaidHandler } from "./raid";
import { redemptionStatusHandler, rewardDeleteHandler } from "./rewards";
import { cancelScheduledHandler, scheduleStreamHandler } from "./schedule";
import { ctx, httpError, noAnswer, scope, servicesWith } from "./test-kit";

/* Twitch did the work, but we never heard so: the next try must not do more, nor say it wasn't done. */

/** Services that remember a lost answer, as the engine wires them. */
function servicesFor(twitch: Record<string, unknown>): StepServices {
  return { ...servicesWith(twitch), lostAnswers: createRateLimits(memoryStore()).lostAnswers };
}

/** A call that works, but whose first answer gets lost; after that Twitch answers `then` (a refusal), if given. */
function worksUnheard(work: () => void = () => {}, then?: Error) {
  let calls = 0;
  return async () => {
    calls++;
    if (calls === 1) {
      work();
      throw noAnswer();
    }
    if (then) throw then;
  };
}

/** Runs a step twice: the first try ends in a lost answer, the second gives its result. */
async function twice(run: () => Promise<unknown>): Promise<unknown> {
  await expect(run()).rejects.toMatchObject({ retryable: true });
  return run();
}

describe("a step Twitch won't do twice", () => {
  test("a refund that went through says so instead of ending the run", async () => {
    const redeemed = { event: { redemptionId: "r", reward: { id: "x" } }, steps: {} };
    const services = servicesFor({ channels: { setRedemptionStatus: worksUnheard(undefined, httpError(404)) } });
    const run = () => redemptionStatusHandler.run({ config: { status: "refund" }, scope: redeemed, ctx, services });
    expect(await twice(run)).toEqual({ ok: true, message: "Refunded the redemption" });
  });

  test("a ban and a cancelled raid", async () => {
    const bans = servicesFor({ moderation: { banUser: worksUnheard(undefined, httpError(400)) } });
    expect(await twice(() => banHandler.run({ config: { userId: "67890", state: "ban" }, scope, ctx, services: bans }))).toEqual({ ok: true, message: "Banned them" });
    const raids = servicesFor({ raids: { cancelRaid: worksUnheard(undefined, httpError(404)) } });
    expect(await twice(() => cancelRaidHandler.run({ config: {}, scope, ctx, services: raids }))).toEqual({ ok: true, message: "Cancelled the raid" });
  });
});

describe("a step that looks first", () => {
  test("a poll that ended, a winner that was paid and a reward that was deleted", async () => {
    const poll = { id: "p", status: "ACTIVE" };
    const polls = servicesFor({ polls: { getLatestPoll: async () => poll, endPoll: worksUnheard(() => void (poll.status = "TERMINATED")) } });
    expect(await twice(() => endPollHandler.run({ config: { show: "results" }, scope, ctx, services: polls }))).toEqual({ ok: true, message: "Ended the poll" });

    const prediction = { id: "pr", status: "LOCKED", outcomes: [{ id: "o1", title: "Yes" }] };
    const paid: string[] = [];
    const end = worksUnheard(() => void (prediction.status = "RESOLVED"));
    const predictions = servicesFor({ predictions: { getLatestPrediction: async () => prediction, endPrediction: async (id: string) => (paid.push(id), end()) } });
    const resolve = () => endPredictionHandler.run({ config: { action: "resolve", winner: "Yes" }, scope, ctx, services: predictions });
    expect(await twice(resolve)).toEqual({ ok: true, message: "Picked the winner: Yes" });
    expect(paid).toEqual(["pr"]);

    let rewards = [{ id: "r1", title: "Hydrate" }];
    const channels = servicesFor({ channels: { getCustomRewards: async () => rewards, deleteCustomReward: worksUnheard(() => void (rewards = [])) } });
    expect(await twice(() => rewardDeleteHandler.run({ config: { title: "Hydrate" }, scope, ctx, services: channels }))).toEqual({ ok: true, message: 'Deleted the reward "Hydrate"' });
  });

  test("only the action counts as lost, not the look before it", async () => {
    let looks = 0;
    const services = servicesFor({ polls: { getLatestPoll: async () => (++looks === 1 ? Promise.reject(noAnswer()) : null) } });
    expect(await twice(() => endPollHandler.run({ config: { show: "results" }, scope, ctx, services }))).toEqual({ skip: "There was no poll running." });
  });

  test("a stream that was put on the schedule is found, not refused as an overlap", async () => {
    const segments: { id: string; start_time: string }[] = [];
    let sent = "";
    const create = worksUnheard(() => void segments.push({ id: "s1", start_time: sent }), httpError(400));
    const createSegment = async (segment: { start_time: string }) => {
      sent = segment.start_time;
      return create();
    };
    const services = servicesFor({ schedule: { getUpcomingSegments: async () => segments, createSegment } });
    const config = { when: { days: [1], time: "19:00", timeZone: "Europe/Amsterdam" }, minutes: 60, recurring: false, title: "", category: "" };
    expect(await twice(() => scheduleStreamHandler.run({ config, scope, ctx, services }))).toMatchObject({ ok: true, outputs: { segmentId: "s1" } });
  });
});

describe("a step that would do more the second time", () => {
  test("cancelling a scheduled stream never reaches for the next one", async () => {
    const soon = (hours: number) => new Date(Date.now() + hours * 3_600_000).toISOString();
    const segments = [
      { id: "s1", title: "Monday", start_time: soon(1), canceled_until: null as string | null },
      { id: "s2", title: "Tuesday", start_time: soon(25), canceled_until: null as string | null },
    ];
    const cancelSegment = async (id: string) => {
      const segment = segments.find((s) => s.id === id);
      if (segment) segment.canceled_until = segment.start_time;
      throw noAnswer();
    };
    const services = servicesFor({ schedule: { getUpcomingSegments: async () => segments, cancelSegment } });
    const result = await cancelScheduledHandler.run({ config: { titleHas: "" }, scope, ctx, services });
    expect(result).toEqual({ skip: expect.stringContaining("may not have happened") });
    expect(segments[1]?.canceled_until).toBeNull();
  });

  test("a warning, a marker and an ad aren't tried again", async () => {
    const lost = async () => Promise.reject(noAnswer("ECONNABORTED"));
    const services = servicesFor({ moderation: { warnUser: lost }, markers: { createMarker: lost }, ads: { startCommercial: lost } });
    const results = await Promise.all([
      warnHandler.run({ config: { userId: "67890", reason: "Spam" }, scope, ctx, services }),
      markerHandler.run({ config: {}, scope, ctx, services }),
      runAdHandler.run({ config: { seconds: "60" }, scope, ctx, services }),
    ]);
    for (const result of results) expect(result).toEqual({ skip: expect.stringContaining("may not have happened") });
  });
});

test("trouble at Twitch's login server never means it may be done: the step itself wasn't sent yet", () => {
  const login = Object.assign(httpError(502), { config: { url: "https://id.twitch.tv/oauth2/token" } });
  expect(answerLost(login)).toBe(false);
  expect(answerLost(httpError(502))).toBe(true);
});
