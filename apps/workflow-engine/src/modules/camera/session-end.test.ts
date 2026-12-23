import { expect, test } from "bun:test";
import { createSessionEndLookup } from "./session-end";

const NOW = Date.parse("2026-12-23T12:00:00Z");
const ago = (seconds: number) => new Date(NOW - seconds * 1000).toISOString();

const lookup = (endedAt: string | null, lastStatsAt: string | null) =>
  createSessionEndLookup({ endedAt: async () => endedAt, lastStatsAt: async () => lastStatsAt, now: () => NOW })("session");

test("a session that was ended says so itself", async () => {
  expect(await lookup(ago(5), ago(1))).toBe(NOW - 5000);
});

test("an open session whose stats still come in is on: only the live samples are away", async () => {
  expect(await lookup(null, ago(60))).toBeNull();
  expect(await lookup(null, ago(120))).toBeNull();
});

test("an open session without new stats stopped at the last ones: its server crashed", async () => {
  expect(await lookup(null, ago(150))).toBe(NOW - 150_000);
});

test("a session that never had stats proves nothing", async () => {
  expect(await lookup(null, null)).toBeNull();
});
