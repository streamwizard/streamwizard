import { expect, test } from "bun:test";
import { savedAgo } from "./restore-changes-dialog";

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
const ago = (ms: number) => savedAgo(new Date(Date.now() - ms).toISOString());

test.each([
  [10_000, "less than a minute ago"],
  [MINUTE, "a minute ago"],
  [5 * MINUTE, "5 minutes ago"],
  [59 * MINUTE, "59 minutes ago"],
  [HOUR, "an hour ago"],
  [23 * HOUR, "23 hours ago"],
  [DAY, "a day ago"],
  [3 * DAY, "3 days ago"],
])("%d ms back reads as %s", (ms, text) => {
  expect(ago(ms)).toBe(text);
});

test("a missing or broken time is just earlier", () => {
  expect(savedAgo(null)).toBe("earlier");
  expect(savedAgo("not a date")).toBe("earlier");
});
