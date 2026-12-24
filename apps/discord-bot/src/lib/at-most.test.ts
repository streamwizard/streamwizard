import { expect, test } from "bun:test";
import { atMost } from "./at-most";

test("the rest waits in line, and a failure makes room too", async () => {
  const twoAtOnce = atMost(2);
  const ends: (() => void)[] = [];
  const started: number[] = [];
  const work = [0, 1, 2, 3].map((n) =>
    twoAtOnce(async () => {
      started.push(n);
      await new Promise<void>((resolve) => ends.push(resolve));
      if (n === 0) throw new Error("no answer");
      return n;
    }).catch(() => "failed"),
  );
  await Bun.sleep(1);
  expect(started).toEqual([0, 1]);
  ends[0]!();
  await Bun.sleep(1);
  expect(started).toEqual([0, 1, 2]);
  ends[1]!();
  ends[2]!();
  await Bun.sleep(1);
  expect(started).toEqual([0, 1, 2, 3]);
  ends[3]!();
  expect(await Promise.all(work)).toEqual(["failed", 1, 2, 3]);
  expect(await twoAtOnce(async () => "again")).toBe("again");
});
