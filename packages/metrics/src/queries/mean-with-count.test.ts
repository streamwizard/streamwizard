import { afterAll, expect, mock, spyOn, test } from "bun:test";
import * as client from "../query-client";
import { queryHttpRequests } from "./http-queries";
import { queryWsConnectionDuration } from "./ws-queries";

const row = { _time: "2026-12-23T10:00:00Z", service: "rest-api", method: "GET", route: "/clips", status: "200", role: "subscriber", mean: "100", count: "7" };
let query = "";
spyOn(client, "runFluxQuery").mockImplementation(async (flux, toPoint) => {
  query = flux;
  return [toPoint(row)];
});
afterAll(() => mock.restore());

const oneRowPerSeries = 'pivot(rowKey: ["_time"], columnKey: ["_field"], valueColumn: "_value")';

test("the response time of a series comes with its number of requests", async () => {
  expect(await queryHttpRequests("24h", "1h")).toEqual([
    { time: row._time, service: "rest-api", method: "GET", route: "/clips", status: "200", durationMs: 100, count: 7 },
  ]);
  for (const part of ["every: 1h, fn: mean", "every: 1h, fn: count", oneRowPerSeries]) expect(query).toContain(part);
});

test("the duration of closed connections comes with their number", async () => {
  expect(await queryWsConnectionDuration("24h", "1h")).toEqual([{ time: row._time, role: "subscriber", avgMs: 100, count: 7 }]);
  for (const part of ['r.event == "close"', "every: 1h, fn: mean", "every: 1h, fn: count", oneRowPerSeries]) expect(query).toContain(part);
});

test("a window that isn't a duration never reaches the query", async () => {
  await expect(queryHttpRequests("24h", "1h, fn: max) //")).rejects.toThrow("Invalid window");
});
