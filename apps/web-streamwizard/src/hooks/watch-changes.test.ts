import { beforeEach, describe, expect, test } from "bun:test";
import { type ChangeWatch, MIN_GAP_MS, watchChanges } from "./watch-changes";

let time: number;
let visible: boolean;
let timers: { run: () => void; at: number }[];
let asks: { done(): Promise<void>; fail(): Promise<void> }[];
let watch: ChangeWatch;

const settle = () => new Promise<void>((resolve) => setImmediate(resolve));

function pass(ms: number) {
  time += ms;
  const due = timers.filter(({ at }) => at <= time);
  timers = timers.filter(({ at }) => at > time);
  for (const { run } of due) run();
}

beforeEach(() => {
  time = 100_000;
  visible = true;
  timers = [];
  asks = [];
  watch = watchChanges({
    ask: () =>
      new Promise((resolve, reject) => {
        asks.push({
          done: () => (resolve(), settle()),
          fail: () => (reject(new Error("offline")), settle()),
        });
      }),
    isVisible: () => visible,
    now: () => time,
    setTimer: (run, ms) => {
      const timer = { run, at: time + ms };
      timers.push(timer);
      return timer;
    },
    clearTimer: (id) => void (timers = timers.filter((timer) => timer !== id)),
  });
});

describe("a change in Discord", () => {
  test("is asked for at once", () => {
    watch.changed();
    expect(asks).toHaveLength(1);
  });

  test("many of them ask once more, after the gap", async () => {
    watch.changed();
    await asks[0]!.done();
    for (let i = 0; i < 20; i++) watch.changed();
    expect(asks).toHaveLength(1);
    pass(MIN_GAP_MS - 1);
    expect(asks).toHaveLength(1);
    pass(1);
    expect(asks).toHaveLength(2);
    await asks[1]!.done();
    pass(MIN_GAP_MS * 5);
    expect(asks).toHaveLength(2);
  });

  test("one that comes while it asks isn't lost, and never asks twice at the same time", async () => {
    watch.changed();
    watch.changed();
    pass(MIN_GAP_MS * 2);
    expect(asks).toHaveLength(1);
    await asks[0]!.done();
    expect(asks).toHaveLength(2);
  });

  test("waits until somebody sees the page", () => {
    visible = false;
    watch.left();
    watch.changed();
    expect(asks).toHaveLength(0);
    visible = true;
    watch.back();
    expect(asks).toHaveLength(1);
  });

  test("after a try that failed the next one works", async () => {
    watch.changed();
    await asks[0]!.fail();
    pass(MIN_GAP_MS);
    watch.changed();
    expect(asks).toHaveLength(2);
  });
});

describe("without word from the bot", () => {
  test("coming back asks once, though the browser says it twice", async () => {
    watch.left();
    watch.left();
    watch.back();
    watch.back();
    await asks[0]!.done();
    pass(MIN_GAP_MS * 2);
    expect(asks).toHaveLength(1);
  });

  test("a focus without having been away asks nothing", () => {
    watch.back();
    expect(asks).toHaveLength(0);
  });

  test("a connection that was down asks when it is back, the first one doesn't", () => {
    watch.connected(true);
    expect(asks).toHaveLength(0);
    watch.connected(false);
    watch.connected(false);
    expect(asks).toHaveLength(0);
    watch.connected(true);
    expect(asks).toHaveLength(1);
  });
});

test("nothing is asked after the page is gone", async () => {
  watch.changed();
  await asks[0]!.done();
  watch.changed();
  watch.stop();
  pass(MIN_GAP_MS * 2);
  watch.changed();
  expect(asks).toHaveLength(1);
  expect(timers).toHaveLength(0);
});
