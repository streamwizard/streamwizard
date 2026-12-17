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

  test("shares are whole percent of the total weight", () => {
    expect(pathShares([{ weight: 1 }, { weight: 1 }, { weight: 2 }])).toEqual([25, 25, 50]);
  });
});
