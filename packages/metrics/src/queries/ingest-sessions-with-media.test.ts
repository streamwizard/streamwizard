import { afterAll, beforeEach, expect, spyOn, test } from "bun:test";
import * as queryClient from "../query-client";
import { queryIngestSessionsWithMedia } from "./alert-queries";

let rows: Record<string, string>[] = [];
const run = spyOn(queryClient, "runFluxQuery");
beforeEach(() => {
  rows = [];
  run.mockClear();
  run.mockImplementation(async (_query, mapRow) => rows.map(mapRow));
});
afterAll(() => run.mockRestore());

test("names a session once, however many series its points are in", async () => {
  rows = [{ session_id: "a" }, { session_id: "b" }, { session_id: "a" }];
  expect([...(await queryIngestSessionsWithMedia())]).toEqual(["a", "b"]);
});

test("names nobody when no session has a point with media", async () => {
  expect((await queryIngestSessionsWithMedia()).size).toBe(0);
});

// last() before the filter would judge a session by its newest point alone, and
// one second without media would then be a stall.
test("leaves out the points without media before it takes the last one", async () => {
  await queryIngestSessionsWithMedia("2m");
  const query = run.mock.lastCall![0];
  expect(query).toContain('from(bucket: "ingest-nodes") |> range(start: -2m)');
  const steps = [...query.matchAll(/^ *\|> ((?!yield).*)$/gm)].map((match) => match[1]!);
  expect(steps).toEqual([
    'filter(fn: (r) => r._measurement == "ingest_stream")',
    'filter(fn: (r) => r._field == "kbps" and r._value > 0)',
    "last()",
    'keep(columns: ["session_id"])',
  ]);
});

test("refuses a range that isn't a duration, before it asks", async () => {
  await expect(queryIngestSessionsWithMedia("2m) |> drop(")).rejects.toThrow();
  expect(run).not.toHaveBeenCalled();
});
