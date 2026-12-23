import { afterEach, beforeEach, describe, expect, jest, spyOn, test } from "bun:test";
import { LoadError, fetchOk, loadWithRetry, retryDelayMs } from "./load-with-retry";

const settle = async () => {
  for (let i = 0; i < 5; i++) await Promise.resolve();
};

describe("retryDelayMs", () => {
  test("doubles up to a minute, with up to half of it taken off as jitter", () => {
    expect([1, 2, 3, 4, 5, 6, 50].map((n) => retryDelayMs(n, undefined, () => 1))).toEqual([
      2_000, 4_000, 8_000, 16_000, 32_000, 60_000, 60_000,
    ]);
    expect(retryDelayMs(3, undefined, () => 0)).toBe(4_000);
  });

  test("never waits less than the server asked for", () => {
    const limited = new LoadError("busy", 60_000);
    expect(retryDelayMs(1, limited, () => 0)).toBe(60_000);
    expect(retryDelayMs(1, limited, () => 1)).toBe(75_000);
  });
});

describe("fetchOk", () => {
  const answer = (status: number, headers?: Record<string, string>) =>
    spyOn(globalThis, "fetch").mockImplementation((async () => new Response("{}", { status, headers })) as never);
  const minWait = async () =>
    fetchOk("/x").then(
      () => null,
      (error: LoadError) => error.minWaitMs,
    );
  afterEach(() => {
    jest.restoreAllMocks();
  });

  test("hands back a good answer", async () => {
    answer(200);
    expect(await (await fetchOk("/x")).json()).toEqual({});
  });

  test("a 429 waits out Retry-After, or a minute without one", async () => {
    answer(429, { "Retry-After": "90" });
    expect(await minWait()).toBe(90_000);
    answer(429);
    expect(await minWait()).toBe(60_000);
  });

  test("a server error is retried soon, a refusal less often", async () => {
    answer(502);
    expect(await minWait()).toBe(0);
    answer(403);
    expect(await minWait()).toBe(120_000);
  });
});

describe("loadWithRetry", () => {
  beforeEach(() => {
    jest.useFakeTimers();
    spyOn(console, "warn").mockImplementation(() => {});
    spyOn(console, "debug").mockImplementation(() => {});
  });
  afterEach(() => {
    jest.useRealTimers();
    jest.restoreAllMocks();
  });

  test("tries again until it works, then stops", async () => {
    let calls = 0;
    const loaded: string[] = [];
    const failed: unknown[] = [];
    loadWithRetry(
      async () => {
        calls += 1;
        if (calls < 3) throw new Error("down");
        return "data";
      },
      { label: "x", onLoaded: (v) => loaded.push(v), onFailed: (e) => failed.push(e) },
    );
    await settle();
    expect([calls, failed.length]).toEqual([1, 1]);
    jest.advanceTimersByTime(2_000);
    await settle();
    expect([calls, failed.length]).toEqual([2, 2]);
    jest.advanceTimersByTime(4_000);
    await settle();
    expect(loaded).toEqual(["data"]);
    jest.advanceTimersByTime(600_000);
    await settle();
    expect(calls).toBe(3);
  });

  test("warns once per outage", async () => {
    loadWithRetry(() => Promise.reject(new Error("down")), { label: "x", onLoaded: () => {} });
    for (let i = 0; i < 4; i++) {
      await settle();
      jest.advanceTimersByTime(60_000);
    }
    expect(console.warn).toHaveBeenCalledTimes(1);
  });

  test("a cancelled load neither reports nor retries", async () => {
    let calls = 0;
    const loaded: string[] = [];
    const cancel = loadWithRetry(
      async () => {
        calls += 1;
        return "late";
      },
      { label: "x", onLoaded: (v) => loaded.push(v) },
    );
    cancel();
    await settle();
    const cancelFailing = loadWithRetry(() => (calls++, Promise.reject(new Error("down"))), { label: "x", onLoaded: () => {} });
    await settle();
    cancelFailing();
    jest.advanceTimersByTime(600_000);
    await settle();
    expect([calls, loaded]).toEqual([2, []]);
  });
});
