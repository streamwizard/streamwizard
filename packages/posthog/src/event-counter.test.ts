import { describe, expect, it } from "bun:test";
import { createEventCounter } from "./event-counter";

const MINUTE = 60_000;

function setup() {
  const sent: { who: string; what: string; count: number }[] = [];
  let now = 0;
  const counter = createEventCounter<{ who: string; what: string }>({ now: () => now, send: (counted) => void sent.push(counted) });
  return { sent, counter, advance: (ms: number) => (now += ms) };
}

describe("createEventCounter", () => {
  it("sends one total per kind once its five minutes are up", async () => {
    const { sent, counter, advance } = setup();
    for (let i = 0; i < 250; i++) counter.record({ who: "a", what: "x" });
    counter.record({ who: "a", what: "y" });
    counter.record({ who: "b", what: "x" });
    advance(4 * MINUTE);
    await counter.flush();
    expect(sent).toEqual([]);

    advance(MINUTE);
    await counter.flush();
    expect(sent).toEqual([
      { who: "a", what: "x", count: 250 },
      { who: "a", what: "y", count: 1 },
      { who: "b", what: "x", count: 1 },
    ]);
  });

  it("starts again after a total is sent, so nothing is counted twice or lost", async () => {
    const { sent, counter, advance } = setup();
    counter.record({ who: "a", what: "x" });
    advance(5 * MINUTE);
    await counter.flush();
    counter.record({ who: "a", what: "x" });
    counter.record({ who: "a", what: "x" });
    await counter.flush(true);
    expect(sent.map((total) => total.count)).toEqual([1, 2]);
    expect(counter.openWindows).toBe(0);
  });

  it("stays bounded when fed endless kinds, and still sends them all", async () => {
    const { sent, counter } = setup();
    for (let i = 0; i < 6000; i++) counter.record({ who: `${i}`, what: "x" });
    expect(counter.openWindows).toBeLessThanOrEqual(5000);
    await counter.flush(true);
    expect(sent).toHaveLength(6000);
  });
});
