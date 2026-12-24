import { expect, mock, test } from "bun:test";

mock.module("@/env", () => ({ env: { LIVE_LATENCY_MS: 2000, LIVE_MAX_LATENCY_MS: 5000 } }));
const { chooseLatencyMaxMs, chooseLatencyMs, sessionLatencyMs } = await import("./latency");

test("a new session gets the delay that was asked for, up to the highest allowed", () => {
  expect(chooseLatencyMs(undefined)).toBe(2000);
  expect(chooseLatencyMs(800)).toBe(800);
  expect(chooseLatencyMs(5000)).toBe(5000);
  expect(chooseLatencyMs(8000)).toBe(5000);
});

test("the delay grows only when asked, and only when there is room above it", () => {
  expect(chooseLatencyMaxMs(undefined, 2000)).toBeNull();
  expect(chooseLatencyMaxMs(4000, 2000)).toBe(4000);
  expect(chooseLatencyMaxMs(8000, 2000)).toBe(5000);
  expect(chooseLatencyMaxMs(2000, 2000)).toBeNull();
  expect(chooseLatencyMaxMs(8000, 5000)).toBeNull();
  // The delay came from LIVE_LATENCY_MS, so the phone couldn't know it asked for less.
  expect(chooseLatencyMaxMs(900, 2000)).toBeNull();
});

test("a stored session keeps its own delay; a row without one has the default", () => {
  expect(sessionLatencyMs(3500)).toBe(3500);
  expect(sessionLatencyMs(null)).toBe(2000);
});
