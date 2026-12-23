import { afterEach, beforeEach, describe, expect, jest, setSystemTime, spyOn, test } from "bun:test";
import { LOAD_FAILED_ATTRIBUTE, countCrash, reloadWhenBack } from "./overlay-reload";

const URL = "https://overlay.test/scene";
const FAILED_PAGE = `<div ${LOAD_FAILED_ATTRIBUTE}="true"></div>`;

const settle = async () => {
  for (let i = 0; i < 20; i++) await Promise.resolve();
};
async function advance(ms: number) {
  for (let left = ms; left > 0; left -= 1000) {
    jest.advanceTimersByTime(Math.min(1000, left));
    await settle();
  }
}

describe("reloadWhenBack", () => {
  let answers: (() => Response)[];
  let requests: number;
  let reloads: number;
  let stop: () => void;
  const realFetch = globalThis.fetch;

  beforeEach(() => {
    jest.useFakeTimers();
    spyOn(Math, "random").mockReturnValue(1);
    spyOn(console, "warn").mockImplementation(() => {});
    spyOn(console, "debug").mockImplementation(() => {});
    requests = 0;
    reloads = 0;
    globalThis.fetch = (async () => answers[Math.min(requests++, answers.length - 1)]!()) as unknown as typeof fetch;
  });
  afterEach(() => {
    stop();
    globalThis.fetch = realFetch;
    jest.useRealTimers();
    jest.restoreAllMocks();
  });

  const start = () => {
    stop = reloadWhenBack(URL, 2_000, () => reloads++);
  };

  test("waits first, then reloads once the page loads again", async () => {
    answers = [() => new Response("<main>overlay</main>")];
    start();
    await advance(1_000);
    expect([requests, reloads]).toEqual([0, 0]);
    await advance(1_000);
    expect([requests, reloads]).toEqual([1, 1]);
    await advance(120_000);
    expect(requests).toBe(1);
  });

  test("keeps the transparent page while the server still fails", async () => {
    answers = [
      () => new Response(FAILED_PAGE),
      () => new Response("", { status: 502 }),
      () => {
        throw new TypeError("offline");
      },
      () => new Response("<main>overlay</main>"),
    ];
    start();
    await advance(10_000);
    expect(reloads).toBe(0);
    await advance(10_000);
    expect([requests, reloads]).toEqual([4, 1]);
  });

  test("stops when the page goes away", async () => {
    answers = [() => new Response("<main>overlay</main>")];
    start();
    stop();
    await advance(60_000);
    expect(requests).toBe(0);
  });
});

describe("countCrash", () => {
  const memory = () => {
    const values = new Map<string, string>();
    return {
      getItem: (key: string) => values.get(key) ?? null,
      setItem: (key: string, value: string) => void values.set(key, value),
    };
  };
  beforeEach(() => {
    setSystemTime(new Date("2026-10-08T12:00:00Z"));
  });
  afterEach(() => {
    setSystemTime();
  });

  test("counts crashes across reloads", () => {
    const storage = memory();
    expect([countCrash(storage), countCrash(storage), countCrash(storage)]).toEqual([1, 2, 3]);
  });

  test("starts over after a quiet while", () => {
    const storage = memory();
    countCrash(storage);
    countCrash(storage);
    setSystemTime(new Date("2026-10-08T12:11:00Z"));
    expect(countCrash(storage)).toBe(1);
  });

  test("counts from one again when the stored value isn't ours", () => {
    const storage = memory();
    storage.setItem("overlay-crashes", "not json");
    expect(countCrash(storage)).toBe(1);
  });
});
