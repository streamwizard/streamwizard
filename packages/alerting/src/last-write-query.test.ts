import { describe, expect, it } from "bun:test";
import { buildEventsubLastEventQuery, buildLastWriteByTagQuery } from "@repo/metrics";

describe("buildLastWriteByTagQuery", () => {
  // Grouping by tag before dropping _value merges float and integer fields into
  // one table, and last() fails with a schema collision (ALERT-WORKER-1).
  it("drops _value before grouping so mixed field types never share a table", () => {
    const query = buildLastWriteByTagQuery("obs_node", "node_id", "24h");
    const keepAt = query.indexOf('keep(columns: ["node_id", "_time"])');
    const groupAt = query.indexOf('group(columns: ["node_id"])');
    const lastAt = query.indexOf('last(column: "_time")');
    expect(keepAt).toBeGreaterThan(-1);
    expect(keepAt).toBeLessThan(groupAt);
    expect(groupAt).toBeLessThan(lastAt);
  });

  // group() doesn't order by time: a node whose cpu_pct stopped when it got the
  // new ingest would be judged by that last cpu_pct point.
  it("sorts the last point of every series by time before it takes the newest", () => {
    const steps = [...buildLastWriteByTagQuery("host_system", "node_id", "24h").matchAll(/\|> (last|keep|group|sort)\(.*\)/g)].map((m) => m[0]);
    expect(steps).toEqual([
      "|> last()",
      '|> keep(columns: ["node_id", "_time"])',
      '|> group(columns: ["node_id"])',
      '|> sort(columns: ["_time"])',
      '|> last(column: "_time")',
    ]);
  });

  // Flux rejects union() over an unbounded from(), so every branch carries its own range.
  it("bounds every bucket of a multi-bucket measurement", () => {
    const query = buildLastWriteByTagQuery("http_request", "service", "24h");
    const only = '|> range(start: -24h) |> filter(fn: (r) => r._measurement == "http_request")';
    expect(query).toContain(`union(tables: [from(bucket: "rest-api") ${only}, from(bucket: "ws-server") ${only}, from(bucket: "ingest-nodes") ${only}])`);
  });
});

it("eventsub.silence goes by the bot's sockets, not by rest-api's webhooks", () => {
  expect(buildEventsubLastEventQuery("30m")).toContain('r.transport == "websocket"');
});
