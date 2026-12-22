import { describe, expect, test } from "bun:test";
import { finishShare, lastCounted, postStats, readingTime } from "./post-stats";

const NOW = Date.parse("2026-12-28T12:00:00Z");
const row = {
  views: 12,
  readers: 9,
  finished: 4,
  read_seconds: 95,
  top_links: [{ type: "internal", target: "/pricing", clicks: 5 }],
  measured_at: "2026-12-28T04:00:00+00:00",
};

describe("post stats", () => {
  test("a post that was never counted has no numbers, not zeros", () => {
    expect(postStats(null)).toBeNull();
    expect(lastCounted([{ stats: null }])).toBeNull();
  });

  test("numbers of over two days old mean a daily count was missed", () => {
    expect(postStats(row, NOW)?.counted).toEqual({ at: row.measured_at, late: false });
    expect(postStats({ ...row, measured_at: "2026-12-26T04:00:00+00:00" }, NOW)?.counted.late).toBe(true);
    // One count that ran later in the day than the one before.
    expect(postStats({ ...row, measured_at: "2026-12-27T04:00:00+00:00" }, NOW)?.counted.late).toBe(false);
  });

  test("the list names its last count, also when a post in it is older", () => {
    const old = { measured_at: "2026-11-01T04:00:00+00:00" };
    expect(lastCounted([{ stats: old }, { stats: row }, { stats: null }], NOW)).toEqual({ at: row.measured_at, late: false });
    expect(lastCounted([{ stats: old }], NOW)?.late).toBe(true);
  });

  test("stored links it can't read are left out, the numbers stay", () => {
    expect(postStats(row)?.topLinks).toEqual([{ type: "internal", target: "/pricing", clicks: 5 }]);
    expect(postStats({ ...row, top_links: [{ url: "x" }] })).toMatchObject({ views: 12, topLinks: [] });
  });

  test("the share is of readers, and of nobody there is none", () => {
    expect(finishShare({ readers: 9, finished: 4 })).toBe("44%");
    expect(finishShare({ readers: 3, finished: 0 })).toBe("0%");
    expect(finishShare({ readers: 0, finished: 0 })).toBeNull();
  });

  test("reading time in minutes and seconds", () => {
    expect([0, 45, 60, 125].map(readingTime)).toEqual(["0 sec", "45 sec", "1 min", "2 min 5 sec"]);
  });
});
