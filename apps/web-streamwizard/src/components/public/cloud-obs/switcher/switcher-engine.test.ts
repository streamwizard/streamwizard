import { describe, expect, it } from "bun:test";
import { AUTO_SWITCHER_PLACE_PRESETS, AUTO_SWITCHER_PRESET_SETTINGS } from "@repo/schemas/auto-switcher/constants";
import { DEMO_DELAY_S, initialEngine, progressOf, step, type Engine, type Phase, type Sample } from "./switcher-engine";

const run = (place: (typeof AUTO_SWITCHER_PLACE_PRESETS)[number], seconds: number) => {
  const s = AUTO_SWITCHER_PRESET_SETTINGS[place];
  const frames: Engine[] = [];
  let e = initialEngine();
  for (let i = 0; i < seconds; i++) frames.push((e = step(e, s)));
  return frames;
};

describe("demo switcher walk", () => {
  for (const place of AUTO_SWITCHER_PLACE_PRESETS) {
    it(`${place}: a blocky picture stays live, a choppy one switches, no picture is connection lost`, () => {
      const frames = run(place, 400);
      const statesIn = (phase: Phase) => new Set(frames.filter((f) => f.phase === phase).map((f) => f.state));
      expect(statesIn("blocky")).toEqual(new Set(["live"]));
      expect(statesIn("choppy").has("degraded")).toBe(true);
      expect(statesIn("blackout").has("offline")).toBe(true);
      // Every bad stretch came round at least twice: the walk never hangs.
      expect(frames.at(-1)!.cycle).toBeGreaterThanOrEqual(6);
    });
  }

  it("switches after the frozen time and goes to connection lost after the delay plus the extra wait", () => {
    const s = AUTO_SWITCHER_PRESET_SETTINGS.move;
    let e = initialEngine();
    const good: Sample = { fps: 30, kbps: 4000, drop: 0 };
    for (let i = 0; i < s.startup_after_s; i++) e = step(e, s, good);
    expect(e.state).toBe("live");

    const frozen: Sample = { fps: 1, kbps: 900, drop: 0 };
    for (let i = 1; i < s.fallback_after_s; i++) {
      e = step(e, s, frozen);
      expect(e.state).toBe("live");
      expect(progressOf(e, s).toward).toBe("fallback");
    }
    e = step(e, s, frozen);
    expect(e.state).toBe("degraded");
    expect(e.notices.at(-1)!.kind).toBe("degraded");

    const none: Sample = { fps: 0, kbps: 0, drop: 0 };
    for (let i = 1; i < DEMO_DELAY_S + s.offline_grace_s; i++) e = step(e, s, none);
    expect(e.state).toBe("degraded");
    e = step(e, s, none);
    expect(e.state).toBe("offline");

    // Back from a lost connection takes the back time, not the startup check.
    for (let i = 0; i < s.recover_after_s; i++) e = step(e, s, good);
    expect(e.state).toBe("live");
    expect(e.notices.at(-1)!.kind).toBe("recovered");
  });

  for (const place of AUTO_SWITCHER_PLACE_PRESETS) {
    it(`${place}: stays on the connection-lost scene at least the shortest time on a scene`, () => {
      const s = AUTO_SWITCHER_PRESET_SETTINGS[place];
      const frames = run(place, 400);
      let since = -1;
      for (const [i, f] of frames.entries()) {
        const before = i > 0 ? frames[i - 1]!.state : "startup";
        if (before === "live" && f.state !== "live") since = f.t;
        if (before !== "live" && f.state === "live" && since >= 0) {
          expect(f.t - since).toBeGreaterThanOrEqual(s.min_scene_time_s);
        }
      }
    });
  }

  it("replays exactly", () => {
    expect(run("city", 60)).toEqual(run("city", 60));
  });
});
