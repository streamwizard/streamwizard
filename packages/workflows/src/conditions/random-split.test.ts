import { describe, expect, test } from "bun:test";
import { pathShares, pickRandomPath, seededFraction } from "./random-split";

const paths = [
  { id: "p1", name: "Thanks", weight: 70 },
  { id: "p2", name: "Hype", weight: 30 },
];

describe("random split", () => {
  test("a fraction lands on a path in proportion to the weights", () => {
    expect(pickRandomPath(paths, 0)).toEqual({ kind: "path:p1", label: "Thanks" });
    expect(pickRandomPath(paths, 0.69)).toEqual({ kind: "path:p1", label: "Thanks" });
    expect(pickRandomPath(paths, 0.7)).toEqual({ kind: "path:p2", label: "Hype" });
    expect(pickRandomPath(paths, 0.999)).toEqual({ kind: "path:p2", label: "Hype" });
  });

  test("the same seed always gives the same fraction, in [0, 1)", () => {
    const a = seededFraction("run-1:3");
    expect(seededFraction("run-1:3")).toBe(a);
    expect(a).toBeGreaterThanOrEqual(0);
    expect(a).toBeLessThan(1);
    expect(seededFraction("run-2:3")).not.toBe(a);
  });

  // Fixed run ids (shaped like real ones), so the counts are the same on every run.
  const RUNS = Array.from({ length: 10_000 }, (_, i) => `${i.toString(16).padStart(8, "0")}-1111-5111-8111-111111111111`);

  test("one split spreads its runs evenly", () => {
    const buckets = Array.from({ length: 10 }, () => 0);
    for (const run of RUNS) buckets[Math.floor(seededFraction(`${run}:2`) * 10)]! += 1;
    for (const count of buckets) {
      expect(count).toBeGreaterThan(900);
      expect(count).toBeLessThan(1100);
    }
  });

  test("splits in one run are independent: every pair of sides comes up about as often", () => {
    for (const [first, second] of [[2, 3], [2, 4], [9, 10]]) {
      const sides = { "true true": 0, "true false": 0, "false true": 0, "false false": 0 };
      for (const run of RUNS) sides[`${seededFraction(`${run}:${first}`) < 0.5} ${seededFraction(`${run}:${second}`) < 0.5}`] += 1;
      for (const count of Object.values(sides)) {
        expect(count).toBeGreaterThan(2300);
        expect(count).toBeLessThan(2700);
      }
    }
  });

  test("shares are whole percent of the total weight", () => {
    expect(pathShares([{ weight: 1 }, { weight: 1 }, { weight: 2 }])).toEqual([25, 25, 50]);
  });
});
