import { describe, expect, it } from "bun:test";
import { litBlocks, seededRandom, terrainHeights } from "./pixels";

describe("seededRandom", () => {
  it("gives the same sequence for the same seed, in [0, 1)", () => {
    const a = seededRandom("seed");
    const b = seededRandom("seed");
    const values = Array.from({ length: 50 }, () => a());
    expect(Array.from({ length: 50 }, () => b())).toEqual(values);
    for (const value of values) expect(value >= 0 && value < 1).toBe(true);
    expect(seededRandom("other")()).not.toBe(values[0]);
  });
});

describe("terrainHeights", () => {
  it("stays in bounds and steps by at most one block", () => {
    const heights = terrainHeights("minecraft-challenges", 72, 5);
    expect(heights).toHaveLength(72);
    for (const height of heights) expect(height >= 1 && height <= 5).toBe(true);
    for (let i = 1; i < heights.length; i++) expect(Math.abs(heights[i]! - heights[i - 1]!)).toBeLessThanOrEqual(1);
    expect(terrainHeights("minecraft-challenges", 72, 5)).toEqual(heights);
  });
});

describe("litBlocks", () => {
  it("picks distinct cells inside the grid", () => {
    const blocks = litBlocks("abc", 16, 9, 22);
    expect(blocks).toHaveLength(22);
    expect(new Set(blocks.map((b) => `${b.x},${b.y}`)).size).toBe(22);
    for (const b of blocks) expect(b.x < 16 && b.y < 9 && [1, 2, 3].includes(b.shade)).toBe(true);
  });

  it("never asks for more cells than the grid has", () => {
    expect(litBlocks("abc", 2, 2, 10)).toHaveLength(4);
  });
});
