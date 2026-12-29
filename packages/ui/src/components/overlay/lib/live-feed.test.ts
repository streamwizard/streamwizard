import { afterEach, beforeEach, describe, expect, jest, setSystemTime, spyOn, test } from "bun:test";
import {
  applyPollFrame,
  carryOverPoll,
  expirePoll,
  pollRecheckIn,
  seedPoll,
  type FetchedPoll,
  type PollWidgetFrame,
  type PollWidgetState,
} from "../widgets/poll/poll-widget-state";
import {
  applyPredictionFrame,
  carryOverPrediction,
  expirePrediction,
  predictionRecheckIn,
  seedPrediction,
  type FetchedPrediction,
  type PredictionWidgetFrame,
  type PredictionWidgetState,
} from "../widgets/prediction/prediction-widget-state";
import {
  applyGoalFrame,
  carryOverGoals,
  seedGoals,
  type FetchedGoal,
  type GoalWidgetFrame,
  type GoalWidgetState,
} from "../widgets/goal/goal-widget-state";
import { QUEUE_LIVE } from "../widgets/queue/queue-live";
import { LiveFeed, READ_AGAIN_GAP_MS, type LiveFeedSpec } from "./live-feed";

const T = Date.parse("2026-10-08T12:00:00Z");
const TOKEN = "t".repeat(64);
const MINUTE = 60_000;

const POLL: LiveFeedSpec<{ poll?: FetchedPoll | null }, FetchedPoll | null, PollWidgetState, PollWidgetFrame> = {
  resource: "poll",
  parse: (body) => body.poll ?? null,
  empty: () => null,
  seed: seedPoll,
  carryOver: carryOverPoll,
  recheckIn: pollRecheckIn,
  expire: expirePoll,
  applyFrame: applyPollFrame,
};
const PREDICTION: LiveFeedSpec<
  { prediction?: FetchedPrediction | null },
  FetchedPrediction | null,
  PredictionWidgetState,
  PredictionWidgetFrame
> = {
  resource: "prediction",
  parse: (body) => body.prediction ?? null,
  empty: () => null,
  seed: seedPrediction,
  carryOver: carryOverPrediction,
  recheckIn: predictionRecheckIn,
  expire: expirePrediction,
  applyFrame: applyPredictionFrame,
};
const GOALS: LiveFeedSpec<{ goals?: FetchedGoal[] }, FetchedGoal[], GoalWidgetState, GoalWidgetFrame> = {
  resource: "goals",
  parse: (body) => body.goals ?? [],
  empty: () => ({}),
  seed: seedGoals,
  carryOver: carryOverGoals,
  applyFrame: applyGoalFrame,
};

const choices = (a: number, b: number) => [
  { id: "1", title: "Yes", votes: a },
  { id: "2", title: "No", votes: b },
];
/** A one-minute poll that started at T. */
const poll = (patch: Partial<FetchedPoll> = {}): FetchedPoll => ({
  id: "p1",
  title: "Shoes?",
  choices: choices(3, 1),
  status: "active",
  ends_at: new Date(T + MINUTE).toISOString(),
  ended_at: null,
  ...patch,
});
const pollEnd = (id = "p1"): PollWidgetFrame => ({
  type: "channel.poll.end",
  payload: { id, title: "Shoes?", choices: choices(9, 2), status: "completed" },
});
const outcomes = [{ id: "1", title: "Win", users: 1, channel_points: 10 }];
const prediction = (patch: Partial<FetchedPrediction> = {}): FetchedPrediction => ({
  id: "pr1",
  title: "First try?",
  outcomes,
  status: "active",
  locks_at: new Date(T + MINUTE).toISOString(),
  ended_at: null,
  winning_outcome_id: null,
  ...patch,
});

/** What Twitch answers next: a body, or a status that fails. Tests change it as the stream goes on. */
let answer: unknown;
let requests: string[];
let stop: (() => void) | undefined;

const settle = async () => {
  for (let i = 0; i < 10; i++) await Promise.resolve();
};
/** Moves the clock in small steps, so timers set by an answer still fire on time. */
async function advance(ms: number) {
  await settle();
  for (let left = ms; left > 0; left -= 500) {
    jest.advanceTimersByTime(Math.min(500, left));
    await settle();
  }
}
async function run<TBody, TFetched, TState, TFrame>(spec: LiveFeedSpec<TBody, TFetched, TState, TFrame>) {
  const feed = new LiveFeed(spec, { isEditor: false, token: TOKEN });
  stop = feed.start();
  await settle();
  return feed;
}
const socket = <TFrame>(type: "ws:open" | "ws:close") => ({ type }) as TFrame;

beforeEach(() => {
  jest.useFakeTimers({ now: T });
  requests = [];
  spyOn(console, "warn").mockImplementation(() => {});
  spyOn(console, "debug").mockImplementation(() => {});
  spyOn(globalThis, "fetch").mockImplementation((async (url: string) => {
    requests.push(url);
    return typeof answer === "number" ? new Response("{}", { status: answer }) : Response.json(answer);
  }) as never);
});
afterEach(() => {
  stop?.();
  jest.useRealTimers();
  setSystemTime();
  jest.restoreAllMocks();
});

describe("LiveFeed", () => {
  test("a failed first read is tried again until it works", async () => {
    answer = 502;
    const feed = await run(POLL);
    expect(feed.getSnapshot()).toEqual({ state: null, status: "failed" });
    answer = { poll: poll() };
    await advance(3_000);
    expect(feed.getSnapshot().status).toBe("ready");
    expect(feed.getSnapshot().state?.id).toBe("p1");
    await advance(30_000);
    expect(requests).toEqual(["/api/twitch/poll", "/api/twitch/poll"]);
  });

  test("a failed read keeps what the socket brought in", async () => {
    answer = 502;
    const feed = await run(POLL);
    feed.onFrame(pollEnd());
    await advance(3_000);
    expect(feed.getSnapshot().state?.status).toBe("completed");
  });

  test("a poll that ended while the socket was down is replaced by the read after the reconnect", async () => {
    answer = { poll: poll() };
    const feed = await run(POLL);
    feed.onFrame(socket("ws:open"));
    await advance(6_000);
    expect(requests).toHaveLength(1);

    feed.onFrame(socket("ws:close"));
    answer = { poll: poll({ status: "terminated", ended_at: new Date(T + 5_000).toISOString() }) };
    feed.onFrame(socket("ws:open"));
    await advance(5_000);
    expect(feed.getSnapshot().state).toMatchObject({ id: "p1", status: "terminated", endedAt: T + 5_000 });
  });

  test("an end event that lands during a read isn't undone by its older answer", async () => {
    answer = { poll: poll() };
    const feed = new LiveFeed(POLL, { isEditor: false, token: TOKEN });
    stop = feed.start();
    feed.onFrame(pollEnd());
    await settle();
    expect(feed.getSnapshot().state?.status).toBe("completed");
  });

  test("a poll whose result is up keeps it through a reconnect", async () => {
    answer = { poll: null };
    const feed = await run(POLL);
    feed.onFrame(pollEnd());
    const shown = feed.getSnapshot().state;
    feed.onFrame(socket("ws:close"));
    feed.onFrame(socket("ws:open"));
    await advance(5_000);
    expect(requests).toHaveLength(2);
    expect(feed.getSnapshot().state).toBe(shown);
  });

  test("a poll with no end event is read again just after its closing time", async () => {
    answer = { poll: poll() };
    const feed = await run(POLL);
    await advance(MINUTE);
    expect(requests).toHaveLength(1);
    answer = { poll: poll({ status: "completed", ended_at: new Date(T + MINUTE).toISOString() }) };
    await advance(5_000);
    expect(feed.getSnapshot().state?.status).toBe("completed");
    await advance(10 * MINUTE);
    expect(requests).toHaveLength(2);
  });

  test("an overdue poll goes when Twitch can't be asked either", async () => {
    answer = { poll: poll() };
    const feed = await run(POLL);
    answer = 502;
    await advance(MINUTE + 20_000);
    expect(feed.getSnapshot().state?.id).toBe("p1");
    await advance(MINUTE);
    expect(feed.getSnapshot().state).toBeNull();
  });

  test("a locked prediction is read again until its result is known", async () => {
    answer = { prediction: prediction({ status: "locked" }) };
    const feed = await run(PREDICTION);
    await advance(2 * MINUTE);
    expect(feed.getSnapshot().state?.status).toBe("locked");
    answer = {
      prediction: prediction({ status: "resolved", winning_outcome_id: "1", ended_at: new Date(T + 3 * MINUTE).toISOString() }),
    };
    await advance(2 * MINUTE);
    expect(feed.getSnapshot().state?.status).toBe("resolved");
    await advance(10 * MINUTE);
    expect(requests).toHaveLength(3);
  });

  test("a prediction past its closing time locks when Twitch can't be asked", async () => {
    answer = { prediction: prediction() };
    const feed = await run(PREDICTION);
    answer = 502;
    await advance(3 * MINUTE);
    expect(feed.getSnapshot().state).toMatchObject({ status: "locked", locksAt: null });
  });

  test("a goal that ended while the socket was down stays as a finished one", async () => {
    answer = { goals: [{ id: "g1", type: "follower", description: "", current_amount: 9, target_amount: 10 }] };
    const feed = await run(GOALS);
    feed.onFrame(socket("ws:close"));
    answer = { goals: [] };
    feed.onFrame(socket("ws:open"));
    await advance(5_000);
    expect(feed.getSnapshot().state.follow).toMatchObject({ id: "g1", ended: { achieved: false } });
  });

  test("a reset keeps only what Twitch lists", async () => {
    answer = { poll: null };
    const feed = await run(POLL);
    feed.onFrame(pollEnd());
    feed.reset();
    await settle();
    expect(feed.getSnapshot().state).toBeNull();
  });

  test("stops reading once stopped", async () => {
    answer = 502;
    const feed = await run(POLL);
    stop?.();
    await advance(5 * MINUTE);
    expect(requests).toHaveLength(1);
    expect(feed.getSnapshot().state).toBeNull();
  });
});

describe("a queue, whose event says only that it changed", () => {
  const changed = { type: "streamwizard.viewer_queue" };
  const queue = (waiting: number) => ({ open: true, playing: [], next: [], waiting, join: null });

  test("is read again", async () => {
    answer = queue(0);
    const feed = await run(QUEUE_LIVE);
    await advance(MINUTE);
    answer = queue(1);
    feed.onFrame({ type: "channel.poll.begin" });
    await advance(500);
    expect(requests).toEqual(["/api/twitch/queue"]);
    feed.onFrame(changed);
    await advance(500);
    expect(feed.getSnapshot().state?.waiting).toBe(1);
  });

  test("is read once for everybody who joins at the same time, with the last one in it", async () => {
    answer = queue(0);
    const feed = await run(QUEUE_LIVE);
    for (let waiting = 1; waiting <= 20; waiting++) {
      answer = queue(waiting);
      feed.onFrame(changed);
    }
    await advance(READ_AGAIN_GAP_MS);
    expect(requests).toHaveLength(2);
    expect(feed.getSnapshot().state?.waiting).toBe(20);
  });

  test("is read once more when it changed during a read", async () => {
    answer = queue(0);
    const feed = new LiveFeed(QUEUE_LIVE, { isEditor: false, token: TOKEN });
    stop = feed.start();
    feed.onFrame(changed);
    answer = queue(1);
    await advance(READ_AGAIN_GAP_MS);
    expect(feed.getSnapshot().state?.waiting).toBe(1);
    await advance(MINUTE);
    expect(requests).toHaveLength(2);
  });

  test("doesn't make a refused read come back sooner", async () => {
    answer = 429;
    const feed = await run(QUEUE_LIVE);
    for (let i = 0; i < 10; i++) {
      feed.onFrame(changed);
      await advance(3_000);
    }
    expect(requests).toHaveLength(1);
  });
});
