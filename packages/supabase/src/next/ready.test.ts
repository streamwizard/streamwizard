import { expect, spyOn, test } from "bun:test";
import { createReadyCheck } from "./ready";

spyOn(console, "warn").mockImplementation(() => {});

const answers = async () => {};
const refuses = async () => {
  throw new Error("connection refused");
};

test("ready when every service answers", async () => {
  expect(await createReadyCheck({ database: answers, "rest-api": answers })()).toEqual({
    ready: true,
    checks: { database: true, "rest-api": true },
  });
});

test("names the service that doesn't answer, and not why", async () => {
  expect(await createReadyCheck({ database: refuses, "rest-api": answers })()).toEqual({
    ready: false,
    checks: { database: false, "rest-api": true },
  });
});

test("gives up on a service that never answers", async () => {
  const hangs = (signal: AbortSignal) => new Promise((_, reject) => signal.addEventListener("abort", () => reject(signal.reason)));
  expect(await createReadyCheck({ database: hangs }, { timeoutMs: 5 })()).toEqual({ ready: false, checks: { database: false } });
});

test("asks once for many requests, and again after ten seconds", async () => {
  let asked = 0;
  let now = 0;
  const check = createReadyCheck({ database: async () => void asked++ }, { now: () => now });
  await Promise.all([check(), check(), check()]);
  now = 9_999;
  await check();
  expect(asked).toBe(1);
  now = 10_000;
  await check();
  expect(asked).toBe(2);
});
