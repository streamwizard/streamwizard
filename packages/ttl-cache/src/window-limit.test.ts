import { expect, test } from "bun:test";
import { createWindowLimit } from "./window-limit";

test("is over the limit from the first call past it, per key", () => {
  const over = createWindowLimit({ limit: 2, windowMs: 1000, now: () => 0 });
  expect([over("a"), over("a"), over("a"), over("a")]).toEqual([false, false, true, true]);
  expect(over("b")).toBe(false);
});

test("starts again when the window that began with the first call ends", () => {
  let now = 0;
  const over = createWindowLimit({ limit: 1, windowMs: 1000, now: () => now });
  expect([over("a"), over("a")]).toEqual([false, true]);
  now = 999;
  expect(over("a")).toBe(true);
  now = 1000;
  expect([over("a"), over("a")]).toEqual([false, true]);
});

test("a limit of zero lets nothing through", () => {
  expect(createWindowLimit({ limit: 0, windowMs: 1000 })("a")).toBe(true);
});

test("forgets the oldest key past maxEntries", () => {
  const over = createWindowLimit({ limit: 1, windowMs: 1000, maxEntries: 1, now: () => 0 });
  over("a");
  over("b");
  expect(over("a")).toBe(false);
});
