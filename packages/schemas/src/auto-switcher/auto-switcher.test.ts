import { describe, expect, test } from "bun:test";
import { resolveAutoSwitcherThresholds, scaleThresholdsToLatency } from "./auto-switcher";
import { AUTO_SWITCHER_PRESET_THRESHOLDS as P } from "./constants";

const simple = (preset: "relaxed" | "balanced" | "fast") => ({
  mode: "simple" as const,
  sensitivity_preset: preset,
  advanced_thresholds: null,
});

describe("presets against a session's latency budget", () => {
  test("with 2 s, RTT and trigger halve; the rest stays", () => {
    const rows = (["relaxed", "balanced", "fast"] as const).map((p) => {
      const t = resolveAutoSwitcherThresholds(simple(p), 2000);
      return [t.rtt_max_ms, t.rtt_trigger_polls, t.bitrate_trigger_polls, t.loss_trigger_polls];
    });
    expect(rows).toEqual([
      [1000, 3, 3, 3],
      [750, 2, 2, 2],
      [500, 1, 1, 1],
    ]);
    const balanced = resolveAutoSwitcherThresholds(simple("balanced"), 2000);
    expect({ ...balanced, rtt_max_ms: 0, rtt_trigger_polls: 0, bitrate_trigger_polls: 0, loss_trigger_polls: 0 }).toEqual({
      ...P.balanced,
      rtt_max_ms: 0,
      rtt_trigger_polls: 0,
      bitrate_trigger_polls: 0,
      loss_trigger_polls: 0,
    });
  });

  test("4 s or no budget leaves the preset as it is", () => {
    expect(resolveAutoSwitcherThresholds(simple("fast"), 4000)).toEqual(P.fast);
    expect(resolveAutoSwitcherThresholds(simple("fast"))).toBe(P.fast);
  });

  test("a budget below 800 ms counts as 800; a trigger never drops below 1 poll", () => {
    expect(scaleThresholdsToLatency(P.balanced, 100)).toEqual(scaleThresholdsToLatency(P.balanced, 800));
    expect(scaleThresholdsToLatency(P.fast, 800)).toMatchObject({ rtt_max_ms: 200, rtt_trigger_polls: 1 });
    expect(scaleThresholdsToLatency(P.relaxed, 5000)).toMatchObject({ rtt_max_ms: 2500, rtt_trigger_polls: 8 });
    expect(scaleThresholdsToLatency(P.fast, 0)).toBe(P.fast);
    expect(scaleThresholdsToLatency(P.fast, Number.NaN)).toBe(P.fast);
  });

  test("a huge budget counts as 8000 ms; 0 leaves the preset", () => {
    const capped = scaleThresholdsToLatency(P.relaxed, 8000);
    expect(capped).toMatchObject({ rtt_max_ms: 4000, bitrate_trigger_polls: 12, rtt_trigger_polls: 12, loss_trigger_polls: 12 });
    for (const huge of [8001, 1e9, Number.MAX_SAFE_INTEGER, Number.POSITIVE_INFINITY]) {
      expect(scaleThresholdsToLatency(P.relaxed, huge)).toEqual(capped);
      expect(resolveAutoSwitcherThresholds(simple("relaxed"), huge)).toEqual(capped);
    }
    expect(resolveAutoSwitcherThresholds(simple("fast"), 0)).toBe(P.fast);
  });

  test("advanced thresholds are never scaled", () => {
    const custom = { ...P.balanced, rtt_max_ms: 1234 };
    expect(resolveAutoSwitcherThresholds({ mode: "advanced", sensitivity_preset: "fast", advanced_thresholds: custom }, 2000)).toEqual(custom);
  });

  test("no preset's bitrate floor switches away from the app's floor stream (~630 kbps)", () => {
    for (const t of Object.values(P)) expect(t.bitrate_min_kbps).toBeLessThanOrEqual(600);
  });
});
