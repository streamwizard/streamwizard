import { afterAll, beforeEach, expect, mock, spyOn, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import type { ProbeLatest } from "@repo/metrics";

const metrics = await import("@repo/metrics");
const latest = spyOn(metrics, "queryProbeLatest");
const uptime = spyOn(metrics, "queryProbeUptime");
spyOn(console, "warn").mockImplementation(() => {});
const { readServiceStatus } = await import("@/lib/status/service-status");
const { serviceName, uptimeText } = await import("@/lib/status/status-model");
const { ServiceStatusGrid } = await import("./service-status-grid");
afterAll(() => mock.restore());

const NOW = Date.parse("2027-01-10T12:30:00Z");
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
