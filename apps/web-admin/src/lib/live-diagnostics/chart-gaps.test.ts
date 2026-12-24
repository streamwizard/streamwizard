import { describe, expect, test } from "bun:test";
import { dataDomain, defaultSession, paddedDomain, sessionWindows, withGaps } from "./chart-gaps";

const at = (s: number) => new Date(Date.UTC(2026, 11, 18, 12, 0, s)).toISOString();
const ms = (s: number) => Date.UTC(2026, 11, 18, 12, 0, s);

describe("withGaps", () => {
  test("up to 3 windows apart stays joined", () => {
    expect(withGaps([{ time: at(0), kbps: 1 }, { time: at(10), kbps: 2 }, { time: at(40), kbps: 3 }])).toEqual([
      { t: ms(0), kbps: 1 },
      { t: ms(10), kbps: 2 },
      { t: ms(40), kbps: 3 },
    ]);
  });

  test("more than 3 windows apart: an empty point goes in the gap, so the line breaks", () => {
    const points = withGaps([{ time: at(51), kbps: 3 }, { time: at(0), kbps: 1 }, { time: at(10), kbps: 2 }]);
    expect(points).toEqual([{ t: ms(0), kbps: 1 }, { t: ms(10), kbps: 2 }, { t: ms(20) }, { t: ms(51), kbps: 3 }]);
  });

  test("non-number fields and bad times are left out", () => {
    expect(withGaps([{ time: "nope", kbps: 1 }, { time: at(0), kbps: 1, label: "x" }])).toEqual([{ t: ms(0), kbps: 1 }]);
  });
});

describe("dataDomain", () => {
  const range: [number, number] = [ms(0) - 12 * 3600_000, ms(0) + 2 * 3600_000];
  const none = { feed: [], switches: [] };

  test("first to last row of every chart, padded 3%", () => {
    const d = dataDomain([[{ time: at(0) }], [{ time: at(100) }], null], none, range);
    expect(d).toEqual([ms(0) - 10_000, ms(100) + 10_000]);
    const wide = dataDomain([[{ time: at(0) }, { time: new Date(ms(0) + 1_000_000).toISOString() }]], none, range);
    expect(wide).toEqual([ms(0) - 30_000, ms(0) + 1_030_000]);
  });

  test("switches and closed feed periods count; an open period only with its start", () => {
    const d = dataDomain([[{ time: at(50) }]], { switches: [{ timeMs: ms(0) }], feed: [{ fromMs: ms(20), toMs: range[1] }] }, range);
    expect(d).toEqual([ms(0) - 10_000, ms(50) + 10_000]);
  });

  test("nothing to draw: the whole range", () => {
    expect(dataDomain([[], null], none, range)).toEqual(range);
  });
});

describe("session to chart", () => {
  const H = 3_600_000;
  const T0 = ms(0);
  const sessions = [
    { id: "a", createdAt: new Date(T0).toISOString(), endedAt: new Date(T0 + H).toISOString() },
    { id: "c", createdAt: new Date(T0 + 3 * H).toISOString(), endedAt: null },
    { id: "b", createdAt: new Date(T0 + 2 * H).toISOString(), endedAt: new Date(T0 + 2.5 * H).toISOString() },
  ];
  const none = { feed: [], switches: [] };

  test("windows oldest first; an open session runs to the end of the data", () => {
    expect(sessionWindows(sessions, none, T0 + 4 * H).map((w) => [w.id, w.fromMs, w.toMs, w.problem])).toEqual([
      ["a", T0, T0 + H, false],
      ["b", T0 + 2 * H, T0 + 2.5 * H, false],
      ["c", T0 + 3 * H, T0 + 4 * H, false],
    ]);
  });

  test("default: the newest session with a feed problem or a problem switch", () => {
    const feedInA = { feed: [{ state: "down" as const, fromMs: T0 + 0.5 * H, toMs: T0 + 0.6 * H }], switches: [] };
    expect(defaultSession(sessionWindows(sessions, feedInA, T0 + 4 * H))).toBe("a");
    const problems = {
      feed: [{ state: "degraded" as const, fromMs: T0 + 0.5 * H, toMs: T0 + 0.6 * H }],
      switches: [
        { timeMs: T0 + 2.2 * H, title: "Switch failed", problem: true },
        { timeMs: T0 + 3.5 * H, title: "Switch", problem: false },
      ],
    };
    expect(defaultSession(sessionWindows(sessions, problems, T0 + 4 * H))).toBe("b");
  });

  test("default without problems: the newest session; without sessions: all", () => {
    expect(defaultSession(sessionWindows(sessions, none, T0 + 4 * H))).toBe("c");
    expect(defaultSession([])).toBe("all");
  });

  test("paddedDomain pads 3%, at least one window", () => {
    expect(paddedDomain(T0, T0 + H)).toEqual([T0 - 108_000, T0 + H + 108_000]);
    expect(paddedDomain(T0, T0)).toEqual([T0 - 10_000, T0 + 10_000]);
  });
});
