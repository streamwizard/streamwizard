import { expect, test } from "bun:test";
import { timeSince } from "./duration";

test("time in words", () => {
  const now = Date.parse("2027-01-01T00:00:00Z");
  const ago = (minutes: number) => timeSince(new Date(now - minutes * 60_000), now);
  expect(ago(0.5)).toBe("less than a minute");
  expect(ago(61)).toBe("1 hour, 1 minute");
  expect(ago(24 * 60)).toBe("1 day");
  expect(ago(365 * 24 * 60 + 5)).toBe("1 year");
  expect(ago((365 + 95) * 24 * 60)).toBe("1 year, 3 months");
});
