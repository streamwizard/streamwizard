import { afterAll, expect, spyOn, test } from "bun:test";
import * as queryClient from "../query-client";
import { periodStart, queryProbeLatest, uptimePerProbe, type UptimeRow } from "./probe-queries";

const NOW = Date.parse("2027-01-10T12:30:00Z");
const row = (time: string, up: number, checks: number, probe = "site"): UptimeRow => ({ probe, time, up, checks });

test("a period ends now and starts on a whole hour or day", () => {
  expect(new Date(periodStart("24h", NOW)).toISOString()).toBe("2027-01-09T13:00:00.000Z");
  expect(new Date(periodStart("7d", NOW)).toISOString()).toBe("2027-01-03T18:00:00.000Z");
  expect(new Date(periodStart("30d", NOW)).toISOString()).toBe("2026-12-12T00:00:00.000Z");
});

test("puts every window in its part, and a part without a check stays unknown", () => {
  const { site } = uptimePerProbe(
    [
      row("2027-01-09T14:00:00Z", 60, 60), // 13:00 to 14:00, the first part
      row("2027-01-10T12:00:00Z", 30, 60), // 11:00 to 12:00
      row("2027-01-10T12:30:00Z", 0, 30), // the hour that isn't over yet
    ],
    "24h",
    NOW,
  );
  expect(site!.parts).toHaveLength(24);
  expect([site!.parts[0], site!.parts[1], site!.parts[22], site!.parts[23]]).toEqual([1, null, 0.5, 0]);
  expect(site!.share).toBe(90 / 150);
});

test("keeps probes apart, and leaves out one that wasn't checked in the period", () => {
  const uptime = uptimePerProbe([row("2027-01-10T12:00:00Z", 60, 60), row("2026-12-01T00:00:00Z", 1, 1, "gone")], "7d", NOW);
  expect(Object.keys(uptime)).toEqual(["site"]);
});

test("a check is ready or not only when its newest run said so", async () => {
  const run = spyOn(queryClient, "runFluxQuery");
  afterAll(() => run.mockRestore());
  const rows: Record<string, string | number | null>[] = [
    { probe: "site:ready", _time: "2027-01-10T12:30:00Z", ok: 1, latency_ms: 5, ready: 0 },
    { probe: "web-admin:ready", _time: "2027-01-10T12:30:00Z", ok: 1, latency_ms: 5, ready: 1 },
    { probe: "site", _time: "2027-01-10T12:30:00Z", ok: 1, latency_ms: 5 },
    // It didn't answer this time. The last time it did is a row of its own, with only what that run said.
    { probe: "discord-bot", _time: "2027-01-10T12:00:00Z", ok: null, latency_ms: null, ready: 1 },
    { probe: "discord-bot", _time: "2027-01-10T12:30:00Z", ok: 0, latency_ms: 9, ready: null },
  ];
  run.mockImplementation(async (_query, toResult) => rows.map((found) => toResult(found as Record<string, string>)));
  const latest = await queryProbeLatest();
  expect(latest.map(({ probe, ok, ready }) => [probe, ok, ready])).toEqual([
    ["site:ready", true, false],
    ["web-admin:ready", true, true],
    ["site", true, undefined],
    ["discord-bot", false, undefined],
  ]);
  expect(run.mock.lastCall![0]).toContain('r._field == "ready"');
});
