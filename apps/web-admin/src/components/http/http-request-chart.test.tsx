import { afterAll, afterEach, expect, mock, spyOn, test } from "bun:test";
import type { ReactElement } from "react";
import type { HttpRequestPoint } from "@repo/metrics";
import { SWRConfig } from "swr";
import { installDom } from "@/lib/test-dom";

const dom = await installDom();
spyOn(globalThis, "fetch").mockImplementation((() => new Promise(() => {})) as unknown as typeof fetch);
// recharts draws nothing without a real size: take the rows the chart is given.
let rows: Record<string, unknown>[] = [];
spyOn(await import("@/components/shared/charts/chart-kit"), "ChartCard").mockImplementation(({ children }) => {
  rows = (children as ReactElement<{ data: typeof rows }>).props.data;
  return <></>;
});
const { HttpRequestChart } = await import("./http-request-chart");

afterEach(dom.unmount);
afterAll(async () => {
  mock.restore();
  await dom.restore();
});

const series = (time: string, durationMs: number, count: number, status = "200"): HttpRequestPoint => ({
  time,
  service: "rest-api",
  method: "GET",
  route: "/clips",
  status,
  durationMs,
  count,
});
async function averages(points: HttpRequestPoint[]) {
  await dom.render(
    <SWRConfig value={{ provider: () => new Map() }}>
      <HttpRequestChart initialData={points} />
    </SWRConfig>,
  );
  return rows.map((row) => row.avg_ms);
}

test("one series of 100 ms shows 100", async () => {
  expect(await averages([series("2026-12-23T10:00:00Z", 100, 7)])).toEqual([100]);
});

test("a series counts for as many requests as it had, whatever the order", async () => {
  const points = [
    series("2026-12-23T10:00:00Z", 100, 99),
    series("2026-12-23T10:00:00Z", 1100, 1, "500"),
    series("2026-12-23T11:00:00Z", 40, 1),
  ];
  expect(await averages(points)).toEqual([110, 40]);
  await dom.unmount();
  expect(await averages([...points].reverse())).toEqual([110, 40]);
});
