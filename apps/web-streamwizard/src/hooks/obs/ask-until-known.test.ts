import { expect, test } from "bun:test";
import { askUntilKnown } from "./ask-until-known";
import type { TrackedState } from "./instance-lookup";

function harness(states: TrackedState[], delayMs?: number) {
  const timers: { fn: () => void; ms: number; cleared: boolean }[] = [];
  const answers: TrackedState[] = [];
  const stop = askUntilKnown({
    ask: async () => states.shift()!,
    onAnswer: (state) => answers.push(state),
    delayMs,
    setTimer: (fn, ms) => timers.push({ fn, ms, cleared: false }) - 1,
    clearTimer: (id) => {
      timers[id as number]!.cleared = true;
    },
  });
  return {
    timers,
    answers,
    stop,
    async wait() {
      timers.at(-1)!.fn();
      await new Promise((resolve) => setTimeout(resolve, 0));
    },
  };
}

test("asks again after a failed lookup, less often each time, and answers once", async () => {
  const h = harness([...Array<TrackedState>(6).fill("unknown"), "running"], 5_000);
  for (let i = 0; i < 7; i++) {
    expect(h.answers).toEqual([]);
    await h.wait();
  }
  expect(h.timers.map((timer) => timer.ms)).toEqual([5_000, 5_000, 10_000, 20_000, 40_000, 60_000, 60_000]);
  expect(h.answers).toEqual(["running"]);
});

test("stays quiet once stopped", async () => {
  const waiting = harness(["running"]);
  waiting.stop();
  expect(waiting.timers[0]!.cleared).toBe(true);

  const asking = harness(["crashed"]);
  asking.timers[0]!.fn();
  asking.stop();
  await new Promise((resolve) => setTimeout(resolve, 0));
  expect(asking.answers).toEqual([]);
});
