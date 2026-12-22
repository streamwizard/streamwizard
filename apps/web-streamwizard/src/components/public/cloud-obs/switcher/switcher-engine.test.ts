import { describe, expect, it } from "bun:test";
import { AUTO_SWITCHER_PLACE_PRESETS, AUTO_SWITCHER_PRESET_SETTINGS } from "@repo/schemas/auto-switcher/constants";
import { BUFFERED_S, initialEngine, progressOf, step, type Engine, type Phase, type Sample } from "./switcher-engine";

const run = (place: (typeof AUTO_SWITCHER_PLACE_PRESETS)[number], seconds: number) => {
  const s = AUTO_SWITCHER_PRESET_SETTINGS[place];
  const frames: Engine[] = [];
  let e = initialEngine();
  for (let i = 0; i < seconds; i++) frames.push((e = step(e, s)));
  return frames;
};

describe("demo switcher walk", () => {
  for (const place of AUTO_SWITCHER_PLACE_PRESETS) {
    it(`${place}: a dip stays live, a weak connection switches, no picture is connection lost`, () => {
      const frames = run(place, 400);
      const statesIn = (phase: Phase) => new Set(frames.filter((f) => f.phase === phase).map((f) => f.state));
      expect(statesIn("dip")).toEqual(new Set(["live"]));
      expect(statesIn("weak").has("degraded")).toBe(true);
      expect(statesIn("blackout").has("offline")).toBe(true);
      // Every bad stretch came round at least twice: the walk never hangs.
      expect(frames.at(-1)!.cycle).toBeGreaterThanOrEqual(6);
    });
  }

  it("switches after the frozen time and goes to connection lost after the buffered video plus the extra wait", () => {
    const s = AUTO_SWITCHER_PRESET_SETTINGS.move;
    let e = initialEngine();
    const good: Sample = { kbps: 4000, drop: 0 };
    for (let i = 0; i < s.startup_after_s; i++) e = step(e, s, good);
    expect(e.state).toBe("live");

    const weak: Sample = { kbps: 200, drop: 0 };
    for (let i = 1; i < s.fallback_after_s; i++) {
      e = step(e, s, weak);
      expect(e.state).toBe("live");
      expect(progressOf(e, s).toward).toBe("fallback");
    }
    e = step(e, s, weak);
    expect(e.state).toBe("degraded");
    expect(e.notices.at(-1)!.kind).toBe("degraded");

    const none: Sample = { kbps: 0, drop: 0 };
    for (let i = 1; i < BUFFERED_S + s.offline_grace_s; i++) e = step(e, s, none);
    expect(e.state).toBe("degraded");
    e = step(e, s, none);
    expect(e.state).toBe("offline");

    // A stream that comes back passes the startup check again.
    for (let i = 0; i < s.startup_after_s; i++) e = step(e, s, good);
    expect(e.state).toBe("live");
    expect(e.notices.at(-1)!.kind).toBe("recovered");
  });

  it("one good second starts the bad count again, one bad second the way back", () => {
    const s = AUTO_SWITCHER_PRESET_SETTINGS.move;
    const good: Sample = { kbps: 4000, drop: 0 };
    const lossy: Sample = { kbps: 4000, drop: 9 };
    let e = initialEngine();
    const feed = (sample: Sample, seconds: number) => {
      for (let i = 0; i < seconds; i++) e = step(e, s, sample);
    };
    feed(good, s.startup_after_s);
    feed(lossy, s.fallback_after_s - 1);
    feed(good, 1);
    feed(lossy, s.fallback_after_s - 1);
    expect(e.state).toBe("live");
    feed(lossy, 1);
    expect(e.state).toBe("degraded");
    feed(good, s.recover_after_s - 1);
    feed(lossy, 1);
    feed(good, s.recover_after_s - 1);
    expect(e.state).toBe("degraded");
    feed(good, 1);
    expect(e.state).toBe("live");
  });

  it("replays exactly", () => {
    expect(run("city", 60)).toEqual(run("city", 60));
  });
});
