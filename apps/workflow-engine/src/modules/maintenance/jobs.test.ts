import { describe, expect, test } from "bun:test";
import { isMissed, plannedTime, runRetention } from "./jobs";

describe("runRetention", () => {
  test("keeps deleting in batches until a short batch", async () => {
    const batches = [5000, 5000, 12];
    const calls: number[] = [];
    const total = await runRetention({
      purgeExpiredRuns: async (limit) => {
        calls.push(limit);
        return batches.shift() ?? 0;
      },

    });
    expect(total).toBe(10_012);
    expect(calls).toEqual([5000, 5000, 5000]);
  });

  test("stops after the batch cap", async () => {
    let calls = 0;
    await runRetention({ purgeExpiredRuns: async () => (calls++, 5000)});
    expect(calls).toBe(50);
  });
});

test("a schedule's minute from before the engine was down is skipped, one that is only late isn't", () => {
  const planned = new Date("2026-12-21T20:00:00Z");
  expect(isMissed(planned, planned.getTime() + 2 * 60_000)).toBe(false);
  expect(isMissed(planned, planned.getTime() + 6 * 60_000)).toBe(true);
});

describe("plannedTime", () => {
  const at = (time: string) => Date.parse(`2026-12-21T${time}Z`);

  test("a scheduler's job counts as the minute it was planned for, not the one it was made in", () => {
    // Made by the 19:59 tick, a moment after that one started.
    const job = { timestamp: at("19:59:00.085"), opts: { delay: 59_915, prevMillis: at("20:00:00.000") } };
    expect(plannedTime(job).toISOString()).toBe("2026-12-21T20:00:00.000Z");
  });

  test("a job without a scheduler's planned time uses when it was added plus its delay", () => {
    expect(plannedTime({ timestamp: at("19:59:30.000"), opts: { delay: 30_000 } }).toISOString()).toBe("2026-12-21T20:00:00.000Z");
    expect(plannedTime({ timestamp: at("20:00:00.000"), opts: {} }).toISOString()).toBe("2026-12-21T20:00:00.000Z");
  });
});
