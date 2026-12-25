import { afterEach, beforeEach, expect, it, jest } from "bun:test";
import { createPace, type Urgency } from "./discord-pace";

let stop: AbortController;
beforeEach(() => {
  jest.useFakeTimers();
  stop = new AbortController();
});
afterEach(() => void jest.useRealTimers());

/** Lets the clock run, and everybody whose turn it was go on. */
async function pass(ms: number): Promise<void> {
  await Promise.resolve();
  for (let gone = 0; gone < ms; gone += 10) {
    jest.advanceTimersByTime(10);
    await Promise.resolve();
  }
}

/** Asks for turns, and keeps who got one and when. */
function askers(takeTurn: ReturnType<typeof createPace>) {
  const start = performance.now();
  const turns: { who: string; at: number }[] = [];
  const refused: string[] = [];
  return {
    turns,
    refused,
    ask: (who: string, urgency: Urgency, options?: { isPatient?: boolean }) =>
      void takeTurn(urgency, options).then((hasTurn) => {
        if (hasTurn) turns.push({ who, at: performance.now() - start });
        else refused.push(who);
      }),
  };
}

it("never lets more than its share through in any second, and loses nobody", async () => {
  const { turns, refused, ask } = askers(createPace({ stopping: stop.signal }));
  // Steady work, and in the middle of it 200 at once.
  for (let i = 0; i < 100; i++) {
    ask(`steady ${i}`, "rest");
    if (i === 50) for (let j = 0; j < 200; j++) ask(`burst ${j}`, "end");
    await pass(30);
  }
  await pass(15_000);
  expect([turns.length, refused]).toEqual([300, []]);
  const most = Math.max(...turns.map(({ at }) => turns.filter((turn) => turn.at >= at && turn.at < at + 1000).length));
  expect(most).toBe(35);
});

it("lets starts go first, then endings, then the rest", async () => {
  const { turns, ask } = askers(createPace({ stopping: stop.signal, perSecond: 2 }));
  for (const who of ["now", "at once"]) ask(who, "rest");
  for (const urgency of ["rest", "end", "start", "rest", "end", "start"] as const) ask(urgency, urgency);
  await pass(3_500);
  expect(turns.map(({ who }) => who)).toEqual(["now", "at once", "start", "start", "end", "end", "rest", "rest"]);
});

it("sends away who would wait too long, but not who has to wait as long as it takes", async () => {
  const { turns, refused, ask } = askers(createPace({ stopping: stop.signal, perSecond: 1, longestWaitMs: 3_000 }));
  for (let i = 0; i < 6; i++) ask(`${i}`, "rest");
  ask("patient", "rest", { isPatient: true });
  await pass(10_000);
  expect(turns.map(({ who }) => who)).toEqual(["0", "1", "2", "patient"]);
  expect(refused).toEqual(["3", "4", "5"]);
});

it("lets no line grow without end", async () => {
  const { turns, refused, ask } = askers(createPace({ stopping: stop.signal, perSecond: 10, longestLine: 20 }));
  for (let i = 0; i < 1000; i++) ask("many", "rest");
  ask("start", "start");
  await pass(5_000);
  expect([turns.length, refused.length]).toEqual([31, 970]);
  expect(turns.findIndex(({ who }) => who === "start")).toBe(10);
});

it("tells everybody at once when the process stops, also who asks after that", async () => {
  const { turns, refused, ask } = askers(createPace({ stopping: stop.signal, perSecond: 1 }));
  ask("first", "rest");
  ask("waiting", "start");
  ask("patient", "rest", { isPatient: true });
  await pass(100);
  stop.abort();
  ask("late", "start");
  await pass(5_000);
  expect(turns.map(({ who }) => who)).toEqual(["first"]);
  expect(refused.sort()).toEqual(["late", "patient", "waiting"]);
});
