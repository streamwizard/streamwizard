import { afterAll, beforeEach, expect, mock, spyOn, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import type { ProbeLatest } from "@repo/metrics";

const metrics = await import("@repo/metrics");
const latest = spyOn(metrics, "queryProbeLatest");
const uptime = spyOn(metrics, "queryProbeUptime");
const commits = spyOn(metrics, "queryProbeCommits");
const lastUp = spyOn(metrics, "queryProbeLastUp");
spyOn(console, "warn").mockImplementation(() => {});
const { readServiceStatus } = await import("@/lib/status/service-status");
const { serviceName, uptimeText } = await import("@/lib/status/status-model");
const { ServiceStatusGrid } = await import("./service-status-grid");
afterAll(() => mock.restore());

const NOW = Date.parse("2027-01-10T12:30:00Z");
const COMMIT = "0123456789abcdef0123456789abcdef01234567";
const check = (probe: string, ok: boolean, minutesAgo = 0): ProbeLatest => ({
  probe,
  ok,
  latencyMs: 41.6,
  checkedAt: new Date(NOW - minutesAgo * 60_000).toISOString(),
});
const page = async () => renderToStaticMarkup(<ServiceStatusGrid initial={await readServiceStatus(NOW)} />);

beforeEach(() => {
  latest.mockResolvedValue([check("site", true), check("rest-api", false), check("obs-node:box-1", true, 60)]);
  uptime.mockResolvedValue({ site: { share: 0.99996, parts: [1, 0.5, null] } });
  commits.mockResolvedValue({ site: COMMIT });
  lastUp.mockResolvedValue({ "rest-api": "2027-01-10T09:30:00Z" });
  lastUp.mockClear();
});

test("a service that is down comes first, and one that isn't checked anymore is never up", async () => {
  const { services, incomplete } = await readServiceStatus(NOW);
  expect(services!.map(({ id, state }) => [id, state])).toEqual([["rest-api", "down"], ["obs-node:box-1", "unknown"], ["site", "up"]]);
  expect(incomplete).toBe(false);
});

test("shows the state, the answer time and the uptime of every service", async () => {
  const html = await page();
  for (const text of ["Website", "42 ms", "99.99%", "Down", "box-1 (OBS)", "Unknown"]) expect(html).toContain(text);
  expect(html).not.toContain(">100%<");
});

test("shows the version of a service that says it, and since when one that is down isn't up", async () => {
  const { services } = await readServiceStatus(NOW);
  expect(services!.map(({ id, commit, lastUpAt }) => [id, commit, lastUpAt])).toEqual([
    ["rest-api", null, "2027-01-10T09:30:00Z"],
    ["obs-node:box-1", null, "2027-01-10T11:30:00.000Z"],
    ["site", COMMIT, "2027-01-10T12:30:00.000Z"],
  ]);
  const html = await page();
  expect(html).toContain(">0123456<");
  expect(html.match(/Version/g)).toHaveLength(1);
  expect(html.match(/Last up/g)).toHaveLength(2);
  lastUp.mockResolvedValue({});
  expect(await page()).toContain("Not up in the last 30 days");
});

test("an app's readiness is part of its card, and an app that isn't ready is never Up", async () => {
  const ready = (probe: string, says: boolean | undefined, minutesAgo = 0): ProbeLatest => ({ ...check(probe, true, minutesAgo), ready: says });
  latest.mockResolvedValue([check("site", true), ready("site:ready", false), check("web-admin", true), ready("web-admin:ready", true), ready("discord-bot", false)]);
  const { services } = await readServiceStatus(NOW);
  expect(services!.map(({ id, state }) => [id, state])).toEqual([["discord-bot", "not-ready"], ["site", "not-ready"], ["web-admin", "up"]]);
  expect(lastUp).not.toHaveBeenCalled();
  const html = await page();
  expect(html).not.toContain(":ready");
  expect(html.match(/>Not ready</g)).toHaveLength(2);
  expect(html.match(/can&#x27;t reach something it needs/g)).toHaveLength(2);
  expect(html).not.toContain("Last up");
});

test("a readiness check that is missing, old, failed or from before it was saved changes nothing", async () => {
  const stateWith = async (site: ProbeLatest, ...rest: ProbeLatest[]) => {
    latest.mockResolvedValue([site, ...rest]);
    return (await readServiceStatus(NOW)).services!.map(({ id, state }) => [id, state]);
  };
  const up = check("site", true);
  const notReady = { ...check("site:ready", true), ready: false };
  expect(await stateWith(up)).toEqual([["site", "up"]]);
  expect(await stateWith(up, { ...check("site:ready", true, 30), ready: false })).toEqual([["site", "up"]]);
  expect(await stateWith(up, check("site:ready", false))).toEqual([["site", "up"]]);
  expect(await stateWith(up, check("site:ready", true))).toEqual([["site", "up"]]);
  // And an app that is down, or wasn't checked, stays that.
  expect(await stateWith(check("site", false), notReady)).toEqual([["site", "down"]]);
  expect(await stateWith(check("site", true, 30), notReady)).toEqual([["site", "unknown"]]);
});

test("doesn't read 30 days of checks when everything is up", async () => {
  latest.mockResolvedValue([check("site", true)]);
  await readServiceStatus(NOW);
  expect(lastUp).not.toHaveBeenCalled();
});

test("without uptime a service has a dash, not 0% or 100%", async () => {
  uptime.mockRejectedValue(new Error("influx is slow"));
  expect((await readServiceStatus(NOW)).incomplete).toBe(true);
  const html = await page();
  expect(html).toContain(">—<");
  expect(html).not.toContain("%<");
});

test("says so when nothing could be read, nothing was saved, or the checks stopped", async () => {
  latest.mockRejectedValue(new Error("influx down"));
  expect(await page()).toContain("Metrics unavailable");
  latest.mockResolvedValue([]);
  expect(await page()).toContain("No checks saved yet");
  latest.mockResolvedValue([check("site", true, 30)]);
  expect(await page()).toContain("Is alert-worker running?");
});

test("uptime is rounded down, and names come from the ids", () => {
  expect([1, 0.99999, 0.5, 0, null].map(uptimeText)).toEqual(["100%", "99.99%", "50.00%", "0.00%", "—"]);
  expect(serviceName("mesh:stun")).toEqual({ name: "stun", group: "NetBird" });
  expect(serviceName("something-new")).toEqual({ name: "something-new", group: "Services" });
});
