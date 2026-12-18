import { describe, expect, test } from "bun:test";
import { dataDomain, withGaps } from "./chart-gaps";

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
