import { afterAll, beforeEach, expect, mock, spyOn, test } from "bun:test";
import * as client from "../query-client";
import {
  queryTwitchCalls,
  queryTwitchEndpoints,
  queryTwitchFailures,
  queryTwitchLatency,
  queryTwitchLowestRemaining,
  queryTwitchRateLimit,
  twitchOutcome,
} from "./twitch-queries";

type Row = Record<string, string>;
const TIME = "2026-12-24T10:00:00Z";
let queries: string[] = [];
let answer: (query: string) => Row[] = () => [];
spyOn(client, "runFluxQuery").mockImplementation(async (query, toPoint) => {
  queries.push(query);
  return answer(query).map(toPoint);
});
beforeEach(() => {
  queries = [];
});
afterAll(() => mock.restore());

test("a status says how the call ended", () => {
  expect(["200", "204", "401", "404", "429", "503", "ERROR", ""].map(twitchOutcome)).toEqual([
    "OK",
    "OK",
    "Refused (4xx)",
    "Refused (4xx)",
    "Rate limited (429)",
    "Twitch error (5xx)",
    "No answer",
    "No answer",
  ]);
});

test("the chart queries add up every service per window", async () => {
  answer = () => [{ _time: TIME, status: "503", app: "twitch-app", _value: "4", mean: "120", count: "9" }];
  expect(await queryTwitchCalls("24h", "1h")).toEqual([{ time: TIME, outcome: "Twitch error (5xx)", count: 4 }]);
  expect(await queryTwitchLatency("24h", "1h")).toEqual([{ time: TIME, bucket: "twitch-app", durationMs: 120, count: 9 }]);
  expect(await queryTwitchRateLimit("24h", "1h")).toEqual([{ time: TIME, bucket: "twitch-app", remaining: 4 }]);
  expect(queries[0]).toContain('group(columns: ["_field", "status"])');
  expect(queries[0]).toContain("every: 1h, fn: sum");
  expect(queries[2]).toContain("every: 1h, fn: min");
  for (const bucket of ["rest-api", "bot", "auto-switcher"]) expect(queries[0]).toContain(`from(bucket: "${bucket}")`);
});

test("an endpoint has all its statuses together, busiest first", async () => {
  const users = { endpoint: "/users", method: "GET" };
  const clips = { endpoint: "/clips", method: "POST" };
  answer = (query) =>
    query.includes("mean()")
      ? [{ ...users, _value: "80" }]
      : [
          { ...clips, status: "202", _value: "5" },
          { ...users, status: "200", _value: "90" },
          { ...users, status: "401", _value: "10" },
        ];
  expect(await queryTwitchEndpoints("24h")).toEqual([
    { ...users, calls: 100, errors: 10, avgDurationMs: 80 },
    { ...clips, calls: 5, errors: 0, avgDurationMs: null },
  ]);
});

test("only what Twitch itself failed counts as a failure", async () => {
  answer = () => Object.entries({ "200": 60, "401": 20, "429": 10, "502": 7, ERROR: 3 }).map(([status, count]) => ({ status, _value: String(count) }));
  expect(await queryTwitchFailures("10m")).toEqual({ calls: 100, failed: 10 });
});

test("the lowest number of points per bucket", async () => {
  answer = () => [{ app: "twitch-app", _value: "12" }];
  expect(await queryTwitchLowestRemaining("1m")).toEqual([{ bucket: "twitch-app", remaining: 12 }]);
  expect(queries[0]).toContain("min()");
});

test("a range or window that isn't a duration never reaches the query", async () => {
  await expect(queryTwitchCalls("24h", "1h) //")).rejects.toThrow("Invalid window");
  await expect(queryTwitchRateLimit("24h", "1h) //")).rejects.toThrow("Invalid window");
  await expect(queryTwitchLatency("24h) //", "1h")).rejects.toThrow("Invalid range");
  expect(queries).toEqual([]);
});
