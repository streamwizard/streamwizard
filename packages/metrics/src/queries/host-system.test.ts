import { afterAll, beforeEach, describe, expect, spyOn, test } from "bun:test";
import * as queryClient from "../query-client";
import { queryHostSystemFieldSums, queryLatestHostSystemFields } from "./alert-queries";

/** The rows InfluxDB gives back, as its client hands them over: every value a string or nothing. */
let rows: Record<string, unknown>[] = [];
const run = spyOn(queryClient, "runFluxQuery");
beforeEach(() => {
  rows = [];
  run.mockClear();
  run.mockImplementation(async (_query, mapRow) => rows.map((row) => mapRow(row as Record<string, string>)));
});
afterAll(() => run.mockRestore());

describe("the last host_system numbers of a node", () => {
  test("hold the clocks of its phones, and leave them out when there are none", async () => {
    const at = "2026-12-24T12:00:00Z";
    rows = [
      { node_id: "phones", _time: at, ingest_clock_drift_ppm_max: "300", ingest_clock_error_ms_max: "114.9", ingest_lookup_failures: "0" },
      { node_id: "idle", _time: at, ingest_clock_drift_ppm_max: null, ingest_lookup_failures: "0" },
    ];
    expect(await queryLatestHostSystemFields()).toEqual([
      { nodeId: "phones", time: at, fields: { ingest_clock_drift_ppm_max: 300, ingest_clock_error_ms_max: 114.9 } },
      { nodeId: "idle", time: at, fields: {} },
    ]);
  });
});

describe("queryHostSystemFieldSums", () => {
  const FIELDS = ["ingest_sessions_refused_full", "ingest_lookup_failures"];

  test("gives one row per node with the sum of each field", async () => {
    rows = [
      { node_id: "a", _field: FIELDS[0], _value: "21" },
      { node_id: "b", _field: FIELDS[0], _value: "0" },
      { node_id: "a", _field: FIELDS[1], _value: "6" },
    ];
    expect(await queryHostSystemFieldSums(FIELDS, "5m")).toEqual([
      { nodeId: "a", sums: { ingest_sessions_refused_full: 21, ingest_lookup_failures: 6 } },
      { nodeId: "b", sums: { ingest_sessions_refused_full: 0 } },
    ]);
  });

  test("adds up only the fields it is asked for, over that range, from the nodes' own bucket", async () => {
    await queryHostSystemFieldSums(FIELDS, "5m");
    const query = run.mock.lastCall![0];
    expect(query).toContain('from(bucket: "ingest-nodes")');
    expect(query).toContain("range(start: -5m)");
    expect(query).toContain(`r._field == "${FIELDS[0]}" or r._field == "${FIELDS[1]}"`);
    expect(query).toMatch(/group\(columns: \["node_id", "_field"\]\)\s+\|> sum\(\)/);
  });

  test("refuses anything that isn't a field name or a duration, before it asks", async () => {
    await expect(queryHostSystemFieldSums([])).rejects.toThrow("Invalid host_system fields");
    await expect(queryHostSystemFieldSums(['x" or true'])).rejects.toThrow("Invalid host_system fields");
    await expect(queryHostSystemFieldSums(FIELDS, "5m) |> drop(")).rejects.toThrow();
    expect(run).not.toHaveBeenCalled();
  });
});
