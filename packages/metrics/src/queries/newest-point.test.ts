import { afterAll, beforeAll, expect, spyOn, test } from "bun:test";
import * as queryClient from "../query-client";
import { queryEventsubLastEvent, queryLatestHostSystemFields } from "./alert-queries";
import { queryObsOutputLatest } from "./obs-output-queries";
import { queryObsInstanceSnapshot } from "./obs-queries";
import { queryActiveIngestSignals } from "./system-queries";
import { queryWsTopMessageTypes } from "./ws-queries";

// group() puts the rows of the series it merges one after the other. Without a
// sort after it, last() takes the end of the last series, which can be a series
// that stopped, and the message types come back by name.
const run = spyOn(queryClient, "runFluxQuery");
beforeAll(() => void run.mockResolvedValue([]));
afterAll(() => run.mockRestore());

const byTime = 'sort(columns: ["_time"])';
const newest = 'last(column: "_time")';

test.each<[string, () => Promise<unknown>, string[]]>([
  ["the last EventSub event, of every event type", () => queryEventsubLastEvent(), ["last()", "group()", byTime, newest]],
  ["an ingest node that changed to another ingest", () => queryLatestHostSystemFields(), ['group(columns: ["node_id"])', byTime, newest]],
  ["a camera that reconnected", () => queryActiveIngestSignals(), ['group(columns: ["stream_key_id"])', byTime, 'last(column: "kbps")']],
  ["an OBS instance that moved to another node", () => queryObsInstanceSnapshot(), ['group(columns: ["instance_id"])', byTime, newest]],
  ["the stream output of an instance that moved", () => queryObsOutputLatest("i-1"), ['group(columns: ["instance_id"])', byTime, newest]],
  ["the most frequent message types", () => queryWsTopMessageTypes(), ["sum()", "group()", 'sort(columns: ["_value"], desc: true)']],
])("sorts after it merges series: %s", async (_name, query, end) => {
  await query();
  const steps = [...run.mock.lastCall![0].matchAll(/^ *\|> ((?!yield).*)$/gm)].map((match) => match[1]!);
  expect(steps.slice(-end.length)).toEqual(end);
});
