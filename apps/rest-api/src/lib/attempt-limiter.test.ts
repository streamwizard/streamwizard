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
