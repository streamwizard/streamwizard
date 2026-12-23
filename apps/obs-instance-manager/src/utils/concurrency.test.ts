import { describe, expect, test } from "bun:test";
import { mapLimit } from "./concurrency";

const tick = () => new Promise((r) => setTimeout(r, 1));

describe("mapLimit", () => {
  test("never runs more than limit at once", async () => {
    let active = 0;
    let peak = 0;
    await mapLimit(Array.from({ length: 20 }, (_, i) => i), 3, async () => {
      active++;
      peak = Math.max(peak, active);
      await tick();
      active--;
    });
    expect(peak).toBe(3);
  });

  test("keeps input order", async () => {
    const out = await mapLimit([30, 10, 20], 2, async (n) => {
      await new Promise((r) => setTimeout(r, n));
      return n * 2;
    });
    expect(out).toEqual([60, 20, 40]);
  });

  test("propagates the first error", async () => {
    await expect(
      mapLimit([1, 2, 3], 2, async (n) => {
        if (n === 2) throw new Error("boom");
        return n;
      }),
    ).rejects.toThrow("boom");
  });

  test("after an error it starts nothing new and waits for what is in flight", async () => {
    const started: number[] = [];
    const finished: number[] = [];
    let release = () => {};
    const held = new Promise<void>((r) => (release = r));

    const run = mapLimit([1, 2, 3, 4], 2, async (n) => {
      started.push(n);
      if (n === 1) throw new Error("boom");
      await held;
      finished.push(n);
    });
    let settled = false;
    const outcome = run.then(
      () => "resolved",
      (e: Error) => e.message,
    );
    void outcome.then(() => (settled = true));
    await tick();
    expect(settled).toBe(false);

    release();
    expect(await outcome).toBe("boom");
    expect(started).toEqual([1, 2]);
    expect(finished).toEqual([2]);
  });

  test("handles empty input", async () => {
    expect(await mapLimit([], 4, async () => 1)).toEqual([]);
  });
});
