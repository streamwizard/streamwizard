import { describe, expect, test } from "bun:test";
import { runRetention } from "./jobs";

describe("runRetention", () => {
  test("keeps deleting in batches until a short batch", async () => {
    const batches = [5000, 5000, 12];
    const calls: number[] = [];
    const total = await runRetention({
      purgeExpiredRuns: async (limit) => {
        calls.push(limit);
        return batches.shift() ?? 0;
      },
      failOrphanedRuns: async () => 0,
    });
    expect(total).toBe(10_012);
    expect(calls).toEqual([5000, 5000, 5000]);
  });

  test("stops after the batch cap", async () => {
    let calls = 0;
    await runRetention({ purgeExpiredRuns: async () => (calls++, 5000), failOrphanedRuns: async () => 0 });
    expect(calls).toBe(50);
  });
});
