import { expect, test } from "bun:test";
import { sessionExpiry } from "./expiry";

const NOW = Date.parse("2026-11-26T11:00:00.000Z");
/** A timestamp as PostgREST sends it. */
const inSeconds = (seconds: number) => new Date(NOW + seconds * 1000).toISOString().replace("Z", "+00:00");

test("states the end in UTC and as whole seconds from now", () => {
  expect(sessionExpiry(inSeconds(86_400), 86_400, NOW)).toEqual({
    expires_at: "2026-11-27T11:00:00.000Z",
    expires_in: 86_400,
  });
  expect(sessionExpiry(inSeconds(59.9), 600, NOW).expires_in).toBe(59);
});

test("never more than the lifetime when the database's clock is ahead, and never below 0", () => {
  expect(sessionExpiry(inSeconds(86_403), 86_400, NOW).expires_in).toBe(86_400);
  expect(sessionExpiry(inSeconds(-5), 86_400, NOW).expires_in).toBe(0);
});
