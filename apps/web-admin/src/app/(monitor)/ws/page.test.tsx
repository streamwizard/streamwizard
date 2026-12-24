import { afterAll, beforeEach, expect, mock, spyOn, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";

const metrics = await import("@repo/metrics");
const queries = (
  [
    "queryWsConnections",
    "queryWsMessages",
    "queryWsAuthFailures",
    "queryWsDroppedMessages",
    "queryWsConnectionDuration",
    "queryWsRoomEvents",
    "queryWsActiveConnectionsEstimate",
    "queryWsTopMessageTypes",
  ] as const
).map((name) => spyOn(metrics, name));
spyOn(console, "warn").mockImplementation(() => {});
const { default: WsDashboard } = await import("./page");
const html = async () => renderToStaticMarkup(await WsDashboard());
const count = (text: string, part: string) => text.split(part).length - 1;

beforeEach(() => queries.forEach((query) => query.mockResolvedValue([])));
afterAll(() => mock.restore());

test("a quiet server reads as healthy", async () => {
  const page = await html();
  expect(count(page, "All good")).toBe(2);
  expect(page).not.toContain("Metrics unavailable");
});

test("metrics that couldn't be read never read as healthy", async () => {
  queries.forEach((query) => query.mockRejectedValue(new Error("influx down")));
  const page = await html();
  expect(page).toContain("Metrics unavailable");
  for (const calm of ["All good", "No auth failures", "No dropped messages", "No messages", "No closed connections", ">0<"]) {
    expect(page).not.toContain(calm);
  }
});

test("one failed query blanks its own numbers only", async () => {
  queries[2]!.mockRejectedValue(new Error("influx down"));
  const page = await html();
  expect(page).toContain("Metrics unavailable");
  expect(count(page, "All good")).toBe(1);
  expect(page).not.toContain("No auth failures");
  expect(page).toContain("No dropped messages");
});

test("the average duration counts every connection, not every point", async () => {
  const point = { time: new Date().toISOString(), role: "subscriber" };
  queries[4]!.mockResolvedValue([
    { ...point, avgMs: 1000, count: 99 },
    { ...point, avgMs: 101_000, count: 1 },
    { ...point, role: "bot", avgMs: 900_000, count: 500 },
  ]);
  expect(await html()).toContain(">2.0s<");
});
