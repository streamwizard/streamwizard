import { describe, expect, test } from "bun:test";
import type { ServerEvent } from "./server-events";
import { buildTimeline, defaultFilters, filterCounts, filterTimeline } from "./timeline";

const ev = (timeMs: number, kind: ServerEvent["kind"], tag: string, problem = false): ServerEvent => ({
  timeMs,
  kind,
  title: tag,
  detail: null,
  problem,
  tag: `${kind}:${tag}`,
  sessionId: null,
});

const events = [ev(1, "session", "start"), ev(3, "switch", "skipped", true), ev(4, "api", "error", true), ev(5, "obs", "auto_restarted"), ev(6, "feed", "down", true)];
const phone = [{ timeMs: 2, text: "stream: live", problem: false }, { timeMs: 7, text: "sender error: x", problem: true }];
const items = buildTimeline(events, phone);

describe("timeline", () => {
  test("one list, oldest first, with sources", () => {
    expect(items.map((i) => [i.timeMs, i.source])).toEqual([
      [1, "api"],
      [2, "phone"],
      [3, "switcher"],
      [4, "api"],
      [5, "obs"],
      [6, "ingest"],
      [7, "phone"],
    ]);
  });

  test("no chip: everything; chips: the union of what they match", () => {
    expect(filterTimeline(items, new Set())).toHaveLength(7);
    expect(filterTimeline(items, new Set(["problems"])).map((i) => i.timeMs)).toEqual([3, 4, 6, 7]);
    expect(filterTimeline(items, new Set(["switches", "phone"])).map((i) => i.timeMs)).toEqual([2, 3, 7]);
    expect(filterTimeline(items, new Set(["sessions"])).map((i) => i.timeMs)).toEqual([1, 6]);
  });

  test("counts per chip", () => {
    expect(filterCounts(items)).toEqual({ problems: 4, switches: 1, sessions: 2, api: 1, obs: 1, phone: 2 });
  });

  test("starts on Problems only when there are problems", () => {
    expect([...defaultFilters(items)]).toEqual(["problems"]);
    expect([...defaultFilters(items.filter((i) => !i.problem))]).toEqual([]);
  });
});
