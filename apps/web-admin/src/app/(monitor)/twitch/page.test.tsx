import { afterAll, beforeEach, expect, mock, spyOn, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";

const metrics = await import("@repo/metrics");
const calls = spyOn(metrics, "queryTwitchCalls");
const latency = spyOn(metrics, "queryTwitchLatency");
const rateLimit = spyOn(metrics, "queryTwitchRateLimit");
const endpoints = spyOn(metrics, "queryTwitchEndpoints");
const queries = [calls, latency, rateLimit, endpoints];
spyOn(console, "warn").mockImplementation(() => {});
const { default: TwitchPage } = await import("./page");
const html = async () => renderToStaticMarkup(await TwitchPage());

beforeEach(() => queries.forEach((query) => query.mockResolvedValue([])));
afterAll(() => mock.restore());

const time = "2026-12-24T10:00:00Z";

test("adds up the calls, the errors, the time they took and the lowest shared limit", async () => {
  calls.mockResolvedValue([
    { time, outcome: "OK", count: 1500 },
    { time, outcome: "Refused (4xx)", count: 30 },
    { time, outcome: "Twitch error (5xx)", count: 20 },
  ]);
  latency.mockResolvedValue([
    { time, bucket: "twitch-app", durationMs: 100, count: 3 },
    { time, bucket: "twitch-client", durationMs: 200, count: 1 },
  ]);
  rateLimit.mockResolvedValue([
    { time, bucket: "twitch-app", remaining: 640 },
    { time, bucket: "twitch-app", remaining: 512 },
    // One streamer's own limit says nothing about the shared one.
    { time, bucket: "twitch-client", remaining: 7 },
  ]);
  endpoints.mockResolvedValue([{ endpoint: "/users", method: "GET", calls: 1550, errors: 50, avgDurationMs: null }]);
  const page = await html();
  for (const text of ["1,550", ">50<", "3.2% of all calls", "125ms", ">512<", "GET /users"]) expect(page).toContain(text);
  expect(page).not.toContain("Metrics unavailable");
});

test("no calls reads as zero", async () => {
  const page = await html();
  expect(page).toContain("No calls in this range.");
  expect(page).not.toContain("Metrics unavailable");
});

test("metrics that couldn't be read never read as no calls", async () => {
  queries.forEach((query) => query.mockRejectedValue(new Error("influx down")));
  const page = await html();
  expect(page).toContain("Metrics unavailable");
  expect(page).not.toContain("No calls in this range.");
  expect(page).not.toContain(">0<");
});
