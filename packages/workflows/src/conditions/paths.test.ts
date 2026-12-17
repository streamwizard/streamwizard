import { describe, expect, test } from "bun:test";
import { choosePath, nextPathId, PathsSchema, storedPaths } from "./paths";

const viewersAtLeast = (n: number) => ({ all: [{ field: "event.viewers", op: "gte" as const, value: n }] });
const PATHS = [
  { id: "big", name: "50+", when: viewersAtLeast(50) },
  { id: "mid", name: "10+", when: viewersAtLeast(10) },
];
const scope = (viewers: number) => ({ event: { viewers }, steps: {} });

describe("choosePath", () => {
  test("the first matching path wins, checked from the top", () => {
    expect(choosePath(PATHS, scope(80))).toEqual({ kind: "path:big", label: "50+" });
    expect(choosePath(PATHS, scope(42))).toEqual({ kind: "path:mid", label: "10+" });
  });

  test("no match takes Otherwise", () => {
    expect(choosePath(PATHS, scope(3))).toEqual({ kind: "otherwise", label: "Otherwise" });
  });

  test("AND groups joined by OR", () => {
    const either = [
      {
        id: "p1",
        name: "Either",
        when: {
          any: [
            { all: [{ field: "event.viewers", op: "gte" as const, value: 100 }] },
            { all: [{ field: "event.viewers", op: "gte" as const, value: 5 }, { field: "event.viewers", op: "lt" as const, value: 7 }] },
          ],
        },
      },
    ];
    expect(choosePath(either, scope(6)).kind).toBe("path:p1");
    expect(choosePath(either, scope(150)).kind).toBe("path:p1");
    expect(choosePath(either, scope(50)).kind).toBe("otherwise");
  });
});

describe("paths", () => {
  test("1 to 5 paths with unique ids and names", () => {
    expect(PathsSchema.safeParse(PATHS).success).toBe(true);
    expect(PathsSchema.safeParse([]).success).toBe(false);
    expect(PathsSchema.safeParse(Array.from({ length: 6 }, (_, i) => ({ ...PATHS[0], id: `p${i}` }))).success).toBe(false);
    expect(PathsSchema.safeParse([PATHS[0], PATHS[0]]).success).toBe(false);
    expect(PathsSchema.safeParse([{ ...PATHS[0], name: " " }]).success).toBe(false);
  });

  test("stored paths are read leniently, and new ids don't clash", () => {
    expect(storedPaths({ paths: [{ id: "p1" }, { id: "bad id" }, "x"] })).toEqual([{ id: "p1", name: "" }]);
    expect(storedPaths({})).toEqual([]);
    expect(nextPathId([{ id: "p1" }, { id: "p3" }])).toBe("p2");
  });
});
