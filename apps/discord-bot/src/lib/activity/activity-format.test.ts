import { afterEach, beforeEach, expect, setSystemTime, test } from "bun:test";
import { oldestKeptDay, resolveTimeframe, TIMEFRAME_CHOICES, yearRange } from "./activity-format";

beforeEach(() => void setSystemTime(new Date("2027-01-31T12:00:00Z")));
afterEach(() => void setSystemTime());

test("in January all of last year is still there, and later in the year a part of it is gone", () => {
  expect(oldestKeptDay() < yearRange(2026).from).toBe(true);
  setSystemTime(new Date("2027-03-15T12:00:00Z"));
  expect(oldestKeptDay()).toBe("2026-02-15");
  expect(yearRange(2025).to < oldestKeptDay()).toBe(true);
});

test("no choice goes back further than what is kept", () => {
  for (const { value } of TIMEFRAME_CHOICES) expect(resolveTimeframe(value).from > oldestKeptDay()).toBe(true);
  expect(resolveTimeframe("12m")).toEqual({ from: "2026-01-31", to: "2027-01-31", label: "the last 12 months" });
});
