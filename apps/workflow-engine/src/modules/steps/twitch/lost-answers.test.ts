import { describe, expect, test } from "bun:test";
import { createRateLimits } from "@/modules/limits/rate";
import { memoryStore } from "@/modules/limits/test-kit";
import type { StepServices } from "../types";
import { whisperHandler } from "./account";
import { runAdHandler, snoozeAdHandler } from "./ads";
import { announcementHandler } from "./announcement";
import { banHandler } from "./bans";
import { clipFromVodHandler, createClipHandler } from "./clip";
import { endPollHandler, endPredictionHandler } from "./end-poll";
import { markerHandler } from "./marker";
import { warnHandler } from "./moderation-actions";
import { answerLost } from "./once";
import { cancelRaidHandler } from "./raid";
import { redemptionStatusHandler, rewardDeleteHandler } from "./rewards";
import { cancelScheduledHandler, scheduleStreamHandler } from "./schedule";
import { shoutoutHandler } from "./shoutout";
import { BROADCASTER, ctx, findIn, httpError, noAnswer, scope, servicesWith } from "./test-kit";

/* Twitch did the work, but we never heard so, or this engine stopped right after: the next try must not do more, nor say it wasn't done. */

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
    const services = servicesFor({ schedule: { findSegment: findIn(segments), createSegment } });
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
    const services = servicesFor({ schedule: { findSegment: findIn(segments), cancelSegment } });
    const result = await cancelScheduledHandler.run({ config: { titleHas: "" }, scope, ctx, services });
    expect(result).toEqual({ skip: expect.stringContaining("may not have happened") });
    expect(segments[1]?.canceled_until).toBeNull();
  });

  test("nor does it after the engine stopped before it could say the stream was cancelled", async () => {
    const segments = [1, 25].map((hours) => ({ id: `s${hours}`, title: "", start_time: new Date(Date.now() + hours * 3_600_000).toISOString(), canceled_until: null as string | null }));
    const cancelled: string[] = [];
    const cancelSegment = async (id: string) => {
      cancelled.push(id);
      for (const segment of segments) if (segment.id === id) segment.canceled_until = segment.start_time;
    };
    const services = servicesFor({ schedule: { findSegment: findIn(segments), cancelSegment } });
    const run = () => cancelScheduledHandler.run({ config: { titleHas: "" }, scope, ctx, services });
    expect(await run()).toMatchObject({ ok: true });
    expect(await run()).toEqual({ skip: expect.stringContaining("may not have happened") });
    expect(cancelled).toEqual(["s1"]);
  });
});

/** The steps Twitch can't be asked about afterwards, each with the call it makes. */
const ONLY_ONCE = [
  { name: "a clip", handler: createClipHandler, config: { title: "", seconds: 30 }, api: "clips", call: "createClip", answer: { data: [{ id: "c" }] } },
  { name: "a clip from a VOD", handler: clipFromVodHandler, config: { title: "Best of", endsAt: "", vodId: "", seconds: 30 }, api: "clips", call: "createClipFromVod", answer: { data: [{ id: "c" }] } },
  { name: "an announcement", handler: announcementHandler, config: { message: "hi", color: "primary" }, api: "chat", call: "sendAnnouncement" },
  { name: "a shoutout", handler: shoutoutHandler, config: { userId: "67890" }, api: "chat", call: "sendShoutout" },
  { name: "a whisper", handler: whisperHandler, config: { userId: "67890", message: "hi" }, api: "chat", call: "sendWhisper" },
  { name: "a warning", handler: warnHandler, config: { userId: "67890", reason: "Spam" }, api: "moderation", call: "warnUser" },
  { name: "a marker", handler: markerHandler, config: {}, api: "markers", call: "createMarker" },
  { name: "an ad", handler: runAdHandler, config: { seconds: "60" }, api: "ads", call: "startCommercial", answer: { length: 60, retry_after: 480 } },
  { name: "an ad snooze", handler: snoozeAdHandler, config: {}, api: "ads", call: "snoozeNextAd" },
];

describe.each(ONLY_ONCE)("$name", ({ handler, config, api, call, answer }) => {
  /** Runs the step with these answers from Twitch, one a call, and yes after that. */
  function step(...failures: Error[]) {
    let calls = 0;
    const asked = async () => {
      const failure = failures[calls++];
      if (failure) throw failure;
      return answer;
    };
    const videos = { getVods: async () => ({ data: [{ id: "v", user_id: BROADCASTER, duration: "1h0m0s" }] }) };
    const services = servicesFor({ videos, [api]: { [call]: asked } });
    return { run: () => handler.run({ config, scope, ctx, services }), calls: () => calls };
  }
  const left = { skip: expect.stringContaining("may not have happened") };

  test("isn't done again when the engine stops right after Twitch did it", async () => {
    const { run, calls } = step();
    expect(await run()).toMatchObject({ ok: true });
    expect(await run()).toEqual(left);
    expect(calls()).toBe(1);
  });

  test("isn't tried again without an answer", async () => {
    const { run, calls } = step(noAnswer("ECONNABORTED"));
    expect(await run()).toEqual(left);
    expect(await run()).toEqual(left);
    expect(calls()).toBe(1);
  });

  test("is tried again after a clear no", async () => {
    const { run, calls } = step(httpError(503));
    await expect(run()).rejects.toMatchObject({ retryable: true });
    expect(await run()).toMatchObject({ ok: true });
    expect(calls()).toBe(2);
  });
});

test("trouble at Twitch's login server never means it may be done: the step itself wasn't sent yet", () => {
  const login = Object.assign(httpError(502), { config: { url: "https://id.twitch.tv/oauth2/token" } });
  expect(answerLost(login)).toBe(false);
  expect(answerLost(httpError(502))).toBe(true);
});
