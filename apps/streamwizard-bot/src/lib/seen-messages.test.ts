import { afterEach, expect, setSystemTime, test } from "bun:test";
import { createSeenMessages } from "./seen-messages";

afterEach(() => void setSystemTime());

test("knows a message for ten minutes", () => {
  const start = new Date("2027-01-01T12:00:00Z").getTime();
  setSystemTime(new Date(start));
  const seen = createSeenMessages();
  expect(seen.isFirst("a")).toBe(true);
  setSystemTime(new Date(start + 10 * 60_000 - 1));
  expect(seen.isFirst("a")).toBe(false);
  setSystemTime(new Date(start + 10 * 60_000));
  expect(seen.isFirst("a")).toBe(true);
});

test("forgets the oldest ones when there are too many", () => {
  const seen = createSeenMessages();
  for (let i = 0; i <= 50_000; i++) seen.isFirst(`m${i}`);
  expect(seen.isFirst("m1")).toBe(false);
  expect(seen.isFirst("m0")).toBe(true);
});
