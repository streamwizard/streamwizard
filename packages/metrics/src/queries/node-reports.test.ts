import { describe, expect, test } from "bun:test";
import { nodesReportingHealth } from "./alert-queries";

const HEALTH = "ingest_sessions_refused_full";
const HOST = "cpu_pct";
const point = (nodeId: string, field: string, time: string) => ({ nodeId, field, time });

describe("nodesReportingHealth", () => {
  test("names the nodes whose newest point came from a health frame", () => {
    expect(
      nodesReportingHealth([
        point("new", HEALTH, "2026-08-16T12:00:00Z"),
        point("old", HOST, "2026-08-16T12:00:00Z"),
      ]),
    ).toEqual(["new"]);
  });

  test("a node that got the new ingest or went back to the old one counts by its last point", () => {
    // The fractions of a second differ in length, so the times don't sort as text.
    expect(
      nodesReportingHealth([
        point("moved", HOST, "2026-08-16T11:59:59.5Z"),
        point("moved", HEALTH, "2026-08-16T12:00:00Z"),
        point("back", HEALTH, "2026-08-16T12:00:00Z"),
        point("back", HOST, "2026-08-16T12:00:00.5Z"),
      ]),
    ).toEqual(["moved"]);
  });

  test("points without a node name nobody", () => {
    expect(nodesReportingHealth([point("", HEALTH, "2026-08-16T12:00:00Z")])).toEqual([]);
    expect(nodesReportingHealth([])).toEqual([]);
  });
});
