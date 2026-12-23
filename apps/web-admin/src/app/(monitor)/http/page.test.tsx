import { afterAll, beforeEach, expect, mock, spyOn, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";

const metrics = await import("@repo/metrics");
const queries = (["queryHttpRequests", "queryHttpRouteStats", "queryHttpRequestCount"] as const).map((name) => spyOn(metrics, name));
spyOn(console, "warn").mockImplementation(() => {});
const { default: HttpDashboard } = await import("./page");
const html = async () => renderToStaticMarkup(await HttpDashboard());

beforeEach(() => queries.forEach((query) => query.mockResolvedValue([])));
afterAll(() => mock.restore());

test("no traffic reads as zero requests", async () => {
  const page = await html();
  expect(page).toContain("No requests in this range.");
  expect(page).not.toContain("Metrics unavailable");
});

test("metrics that couldn't be read never read as no traffic", async () => {
  queries.forEach((query) => query.mockRejectedValue(new Error("influx down")));
  const page = await html();
  expect(page).toContain("Metrics unavailable");
  expect(page).not.toContain("No requests in this range.");
  expect(page).not.toContain(">0<");
});
