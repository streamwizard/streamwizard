import { expect, test } from "bun:test";
import { coalesce } from "./coalesce";

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

test("the first call runs at once, a burst runs once more at the end, then it's idle again", async () => {
  let runs = 0;
  const refresh = coalesce(() => runs++, 30);
  refresh.call();
  expect(runs).toBe(1);
  refresh.call();
  refresh.call();
  refresh.call();
  expect(runs).toBe(1);
  await wait(45);
  expect(runs).toBe(2);
  await wait(45);
  expect(runs).toBe(2);
  refresh.call();
  expect(runs).toBe(3);
  refresh.cancel();
});

test("cancel drops a pending run", async () => {
  let runs = 0;
  const refresh = coalesce(() => runs++, 20);
  refresh.call();
  refresh.call();
  refresh.cancel();
  await wait(40);
  expect(runs).toBe(1);
});
