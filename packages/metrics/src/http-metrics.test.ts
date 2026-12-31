import { afterAll, expect, mock, spyOn, test } from "bun:test";
import type { Point } from "@influxdata/influxdb-client";
import * as influx from "./influx-client";
import { markExpectedAnswer, metricsMiddleware } from "./http-metrics";
import { queryHttpRequestCount } from "./queries/http-queries";
import * as client from "./query-client";

const written: string[] = [];
spyOn(influx, "pushPoint").mockImplementation((point: Point) => void written.push(String(point)));
afterAll(() => mock.restore());

async function answer(status: number, expected: boolean): Promise<string> {
  const values = new Map<string, unknown>();
  const c = {
    req: { method: "post", routePath: "/obs/:id", path: "/obs/1" },
    res: { status },
    set: (key: string, value: unknown) => void values.set(key, value),
    get: (key: string) => values.get(key),
  };
  await metricsMiddleware("rest-api")(c, async () => {
    if (expected) markExpectedAnswer(c);
  });
  return written.at(-1)!;
}

test("only an answer that was marked is written as expected", async () => {
  expect(await answer(409, true)).toContain("expected=true");
  expect(await answer(409, false)).not.toContain("expected");
});

test("an expected answer keeps its status, but is no error", async () => {
  const rows: Record<string, string>[] = [
    { status: "200", _value: "5" },
    { status: "409", expected: "true", _value: "4" },
    { status: "409", _value: "3" },
    { status: "502", _value: "2" },
  ];
  spyOn(client, "runFluxQuery").mockImplementation(async (_query, toPoint) => rows.map(toPoint));
  const counts = await queryHttpRequestCount();
  expect(counts.map(({ status, count, isError }) => [status, count, isError])).toEqual([
    ["200", 5, false],
    ["409", 4, false],
    ["409", 3, true],
    ["502", 2, true],
  ]);
});
