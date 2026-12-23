import { afterEach, describe, expect, test } from "bun:test";
import { startWorkLoop, type WorkLoop } from "./index";

const NEVER = 60 * 60_000;
const settle = () => Bun.sleep(5);

let loop: WorkLoop | undefined;
afterEach(async () => {
  await loop?.stop();
  loop = undefined;
});

const noError = (error: unknown) => {
  throw error;
};

/** A pass that hangs until `finish()` is called. */
function heldPass() {
  const held = { runs: 0, finish: () => {}, signal: undefined as AbortSignal | undefined };
  const pass = (signal: AbortSignal) =>
    new Promise<void>((resolve) => {
      held.runs++;
      held.signal = signal;
      held.finish = resolve;
    });
  return { held, pass };
}

describe("startWorkLoop", () => {
  test("runs at once, then again after the wait", async () => {
    let runs = 0;
    loop = startWorkLoop({ intervalMs: 5, pass: async () => void runs++, onError: noError });
    expect(runs).toBe(1);
    await Bun.sleep(100);
    expect(runs).toBeGreaterThan(2);
  });

  test("wake ends the wait", async () => {
    let runs = 0;
    loop = startWorkLoop({ intervalMs: NEVER, pass: async () => void runs++, onError: noError });
    await settle();
    loop.wake();
    await settle();
    expect(runs).toBe(2);
  });

  test("any number of wakes during a pass give one more pass, never two at once", async () => {
    const { held, pass } = heldPass();
    loop = startWorkLoop({ intervalMs: NEVER, pass, onError: noError });
    loop.wake();
    loop.wake();
    await settle();
    expect(held.runs).toBe(1);
    held.finish();
    await settle();
    expect(held.runs).toBe(2);
    held.finish();
    await settle();
    expect(held.runs).toBe(2);
  });

  test("reports a failed pass and waits, even when woken during it", async () => {
    const errors: unknown[] = [];
    let runs = 0;
    const pass = async () => {
      runs++;
      loop?.wake();
      await settle();
      throw new Error("no database");
    };
    loop = startWorkLoop({ intervalMs: NEVER, pass, onError: (error) => errors.push(error) });
    loop.wake();
    await Bun.sleep(30);
    expect([runs, errors.length]).toEqual([1, 1]);
    loop.wake();
    await settle();
    expect(runs).toBe(2);
  });

  test("stop doesn't sit out the wait", async () => {
    let runs = 0;
    loop = startWorkLoop({ intervalMs: NEVER, pass: async () => void runs++, onError: noError });
    await settle();
    await loop.stop();
    await loop.done;
    loop.wake();
    await settle();
    expect(runs).toBe(1);
  });

  test("stop tells the pass in progress and waits for it", async () => {
    const { held, pass } = heldPass();
    loop = startWorkLoop({ intervalMs: 1, pass, onError: noError });
    let stopped = false;
    const stopping = loop.stop().then(() => void (stopped = true));
    await settle();
    expect([held.signal?.aborted, stopped]).toEqual([true, false]);
    held.finish();
    await stopping;
    expect(held.runs).toBe(1);
  });
});
