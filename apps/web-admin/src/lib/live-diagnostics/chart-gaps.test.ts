import { describe, expect, test } from "bun:test";
import { withGaps } from "./chart-gaps";

const at = (s: number) => new Date(Date.UTC(2026, 11, 18, 12, 0, s)).toISOString();
const ms = (s: number) => Date.UTC(2026, 11, 18, 12, 0, s);

describe("withGaps", () => {
  test("windows next to each other stay joined", () => {
    expect(withGaps([{ time: at(0), kbps: 1 }, { time: at(10), kbps: 2 }])).toEqual([
      { t: ms(0), kbps: 1 },
      { t: ms(10), kbps: 2 },
    ]);
  });

  test("an empty point goes in each gap, so the line breaks", () => {
    const points = withGaps([{ time: at(50), kbps: 3 }, { time: at(0), kbps: 1 }, { time: at(10), kbps: 2 }]);
    expect(points).toEqual([{ t: ms(0), kbps: 1 }, { t: ms(10), kbps: 2 }, { t: ms(20) }, { t: ms(50), kbps: 3 }]);
  });

  test("non-number fields and bad times are left out", () => {
    expect(withGaps([{ time: "nope", kbps: 1 }, { time: at(0), kbps: 1, label: "x" }])).toEqual([{ t: ms(0), kbps: 1 }]);
  });
});
