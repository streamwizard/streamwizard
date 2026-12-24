import { beforeEach, describe, expect, test } from "bun:test";
import { AttemptLimiter } from "./attempt-limiter";

const WINDOW_MS = 60_000;
let now: number;
let limiter: AttemptLimiter;

beforeEach(() => {
  now = 1_000_000;
  limiter = new AttemptLimiter({ windowMs: WINDOW_MS, now: () => now });
});

describe("take", () => {
  test("counts up to the limit, then returns the seconds until the window ends", () => {
    expect(limiter.take([{ key: "a", limit: 2 }])).toBeNull();
    now += 15_000;
    expect(limiter.take([{ key: "a", limit: 2 }])).toBeNull();
    // The window runs from the first attempt, not the last.
    expect(limiter.take([{ key: "a", limit: 2 }])).toBe(45);
    now += 45_000;
    expect(limiter.take([{ key: "a", limit: 2 }])).toBeNull();
  });

  test("keys don't share a count, and a refusal counts nothing", () => {
    limiter.take([{ key: "a", limit: 1 }]);
    expect(limiter.take([{ key: "a", limit: 1 }, { key: "b", limit: 1 }])).toBe(60);
    expect(limiter.take([{ key: "b", limit: 1 }])).toBeNull();
  });
});

test("wait is what take would answer, and counts nothing", () => {
  const limits = [{ key: "a", limit: 1 }, { key: "b", limit: 1 }];
  for (let i = 0; i < 3; i++) expect(limiter.wait(limits)).toBeNull();
  limiter.take([limits[1]!]);
  now += 20_000;
  expect(limiter.wait(limits)).toBe(40);
  expect(limiter.take([limits[0]!])).toBeNull();
  // The one that is blocked longest decides.
  expect(limiter.wait(limits)).toBe(60);
});

test("refund gives an attempt back, in the same window and never below zero", () => {
  expect(limiter.take([{ key: "a", limit: 1 }])).toBeNull();
  limiter.refund(["a", "nobody"]);
  limiter.refund(["a"]);
  now += 10_000;
  expect(limiter.take([{ key: "a", limit: 1 }])).toBeNull();
  expect(limiter.take([{ key: "a", limit: 1 }])).toBe(50);
  expect(limiter.take([{ key: "nobody", limit: 1 }])).toBeNull();
});

test("windowEndsAt is the end of the open window, and counts nothing", () => {
  expect(limiter.windowEndsAt("a")).toBeNull();
  limiter.take([{ key: "a", limit: 2 }]);
  now += 10_000;
  expect(limiter.windowEndsAt("a")).toBe(1_000_000 + WINDOW_MS);
  expect(limiter.take([{ key: "a", limit: 2 }])).toBeNull();
  now += WINDOW_MS;
  expect(limiter.windowEndsAt("a")).toBeNull();
});
