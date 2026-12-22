import { describe, expect, it } from "bun:test";
import { align, diffIds } from "./sequence";

const moves = (before: string, after: string) =>
  diffIds([...before], [...after]).map((step) =>
    step.kind === "removed"
      ? `-${before[step.a]}`
      : step.kind === "added"
        ? `+${after[step.b]}`
        : after[step.b]! + (step.moved ? `(${step.moved})` : ""),
  );

describe("diffIds", () => {
  it("puts what's gone where it used to be", () => {
    expect(moves("abcd", "axcd")).toEqual(["a", "-b", "+x", "c", "d"]);
    expect(moves("ab", "")).toEqual(["-a", "-b"]);
    expect(moves("", "ab")).toEqual(["+a", "+b"]);
  });

  it("keeps an item that is in the list twice", () => {
    expect(moves("aba", "aba")).toEqual(["a", "b", "a"]);
    expect(moves("aa", "a")).toEqual(["a", "-a"]);
    expect(moves("a", "aa")).toEqual(["a", "+a"]);
  });

  it("moves the fewest items and counts places past the ones that stayed", () => {
    expect(moves("abcde", "eabcd")).toEqual(["e(-4)", "a", "b", "c", "d"]);
    expect(moves("abcde", "bcdae")).toEqual(["b", "c", "d", "a(3)", "e"]);
    // The new item isn't a place it moved past.
    expect(moves("abcd", "xbcad")).toEqual(["+x", "b", "c", "a(2)", "d"]);
  });
});

describe("align", () => {
  it("lines up lists too long to compare item by item", () => {
    const before = Array.from({ length: 6_000 }, (_, index) => `line ${index}`);
    const after = before.flatMap((line, index) => (index % 3 === 0 ? [`new ${index}`] : [line]));
    const pairs = align(before, after);
    expect(pairs).toHaveLength(4_000);
    expect(pairs.every(([a, b]) => before[a] === after[b])).toBe(true);
  });

  it("gives up on long lists with nothing in common", () => {
    expect(align(Array(3_000).fill("a"), Array(3_000).fill("b"))).toEqual([]);
  });
});
